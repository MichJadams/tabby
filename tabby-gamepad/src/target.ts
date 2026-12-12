/**
 * Where a pane's shell actually runs: this machine, the host of a Tabby SSH
 * profile, or the far end of an `ssh` typed into a local shell. Completion,
 * tmux and friends ask the target to run things, so they answer for that
 * machine instead of this one.
 */

import { ChildProcess, spawn } from 'child_process'
import { promises as fs, existsSync, mkdirSync } from 'fs'
import * as os from 'os'
import * as path from 'path'

/** Tabby's SSH session object (tabby-ssh SSHSession), the part used here */
export interface SSHLike {
    openExecChannel: (command: string) => Promise<{
        data$: { subscribe: (fn: (data: Uint8Array) => void) => unknown }
        closed$: { subscribe: (fn: () => void) => unknown }
        write: (data: Uint8Array) => Promise<void>
        close: () => Promise<void>
    }>
}

/** A long-running process on the target, talked to over stdin/stdout */
export interface HelperProcess {
    write: (text: string) => void
    onData: (fn: (chunk: string) => void) => void
    /** code is the exit status where known (127 = command not found) */
    onExit: (fn: (code: number|null, reason: string) => void) => void
    kill: () => void
}

export interface ShellTarget {
    kind: 'local' | 'ssh-profile' | 'ssh-command'
    /** Same key = same machine and connection: helpers are kept per key */
    key: string
    /** Host name for messages; null when local */
    host: string|null
    /** Runs a POSIX shell command there; resolves with stdout, trimmed, whatever the exit status */
    exec: (command: string, timeoutMs?: number) => Promise<string>
    /** Starts argv there (quoted for a POSIX login shell when remote) */
    spawn: (argv: string[]) => HelperProcess
    /** False once the connection behind it has gone, so its helpers can be dropped */
    alive: () => boolean
}

const EXEC_TIMEOUT_MS = 8000


export function shellQuote (value: string): string {
    return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

// ---- Processes -----------------------------------------------------------

export interface ProcessInfo {
    pid: number
    ppid: number
    pgrp: number
    /** Foreground process group of the process's terminal */
    tpgid: number
    comm: string
}

/** Every process in /proc, and who each one's children are */
export async function readProcessTable (): Promise<{ processes: Map<number, ProcessInfo>, children: Map<number, number[]> }> {
    const processes = new Map<number, ProcessInfo>()
    const children = new Map<number, number[]>()
    const entries = (await fs.readdir('/proc')).filter(x => /^\d+$/.test(x))
    await Promise.all(entries.map(async entry => {
        try {
            const stat = await fs.readFile(`/proc/${entry}/stat`, 'utf-8')
            // The name sits in parentheses and may itself contain spaces or ")"
            const close = stat.lastIndexOf(')')
            const comm = stat.slice(stat.indexOf('(') + 1, close)
            // After the name: state ppid pgrp session tty_nr tpgid ...
            const fields = stat.slice(close + 2).split(' ')
            const info = { pid: parseInt(entry), ppid: parseInt(fields[1]), pgrp: parseInt(fields[2]), tpgid: parseInt(fields[5]), comm }
            processes.set(info.pid, info)
            children.set(info.ppid, [...children.get(info.ppid) ?? [], info.pid])
        } catch {
            // Exited while we were looking
        }
    }))
    return { processes, children }
}

/** Descendants of pid, breadth first; `stop` prunes a branch below a match */
function descendants (children: Map<number, number[]>, pid: number, stop: (pid: number) => boolean): number[] {
    const found: number[] = []
    const queue = [...children.get(pid) ?? []]
    while (queue.length) {
        const next = queue.shift()!
        found.push(next)
        if (!stop(next)) {
            queue.push(...children.get(next) ?? [])
        }
    }
    return found
}

// ---- ssh command lines -----------------------------------------------------

/** OpenSSH options that take a value (ssh(1) synopsis) */
const SSH_VALUE_OPTIONS = new Set('BbcDEeFIiJLlmOoPpQRSWw'.split(''))
/** Value options not carried over: forwards (would clash with the pane's), control commands, stdio forwarding, log file */
const SSH_DROPPED_VALUE_OPTIONS = new Set('DLRWOE'.split(''))
/** Flags not carried over: tty, background, no command, master mode, verbose, stdin from /dev/null */
const SSH_DROPPED_FLAGS = new Set('tTfNMvn'.split(''))

export interface ParsedSsh {
    /** Options to reuse, flags and values as separate words */
    options: string[]
    destination: string
    /** Remote command after the destination, if any */
    command: string[]
    /** -W (a proxy/jump for another ssh) or -N (forwards only): no remote shell behind it */
    noShell: boolean
}

/** Splits an ssh argv (without argv[0]) into options, destination and remote command */
export function parseSshArgs (args: string[]): ParsedSsh|null {
    const options: string[] = []
    let noShell = false
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--') {
            return args[i + 1] ? { options, destination: args[i + 1], command: args.slice(i + 2), noShell } : null
        }
        if (!arg.startsWith('-') || arg === '-') {
            return { options, destination: arg, command: args.slice(i + 1), noShell }
        }
        // A cluster like -At, -p2222 or -oUser=x
        let flags = ''
        for (let j = 1; j < arg.length; j++) {
            const letter = arg[j]
            if (SSH_VALUE_OPTIONS.has(letter)) {
                let value = arg.slice(j + 1)
                if (!value) {
                    value = args[++i] ?? ''
                }
                if (letter === 'W') {
                    noShell = true
                }
                if (!SSH_DROPPED_VALUE_OPTIONS.has(letter)) {
                    options.push('-' + letter, value)
                }
                break
            }
            if (letter === 'N') {
                noShell = true
            }
            if (!SSH_DROPPED_FLAGS.has(letter)) {
                flags += letter
            }
        }
        if (flags) {
            options.unshift('-' + flags)
        }
    }
    return null
}

function readNulList (text: string): string[] {
    return text.split('\0').filter((x, i, all) => x || i < all.length - 1)
}

// ---- Targets ----------------------------------------------------------------

function childHelper (child: ChildProcess): HelperProcess {
    child.stdout!.setEncoding('utf-8')
    // A helper that dies mid-write shouldn't take Tabby down with an EPIPE
    child.stdin!.on('error', () => null)
    return {
        write: text => child.stdin!.write(text),
        onData: fn => child.stdout!.on('data', fn),
        onExit: fn => {
            child.on('exit', code => fn(code, `exited (${code})`))
            child.on('error', err => fn(null, err.message))
        },
        kill: () => child.kill(),
    }
}

/** Runs argv locally; stdout (trimmed) whatever the exit status, unless `failOn` matches it */
function runLocal (argv: string[], env: typeof process.env, cwd: string|undefined, timeoutMs: number, failOn: (code: number|null) => boolean): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn(argv[0], argv.slice(1), { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf-8').on('data', (x: string) => stdout += x)
        child.stderr.setEncoding('utf-8').on('data', (x: string) => stderr += x)
        const timer = setTimeout(() => {
            child.kill()
            reject(new Error('No answer in time'))
        }, timeoutMs)
        child.on('error', err => {
            clearTimeout(timer)
            reject(err)
        })
        child.on('close', code => {
            clearTimeout(timer)
            if (failOn(code)) {
                const lastLine = stderr.trim().split('\n').pop()
                reject(new Error(lastLine ? lastLine : `exited (${code})`))
            } else {
                resolve(stdout.trim())
            }
        })
    })
}

export const LOCAL_TARGET: ShellTarget = {
    kind: 'local',
    key: 'local',
    host: null,
    exec: (command, timeoutMs = EXEC_TIMEOUT_MS) => runLocal(['sh', '-c', command], process.env, undefined, timeoutMs, () => false),
    spawn: argv => childHelper(spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] })),
    alive: () => true,
}

const profileIds = new WeakMap<object, number>()
let nextProfileId = 1

/** A Tabby SSH profile pane: new channels on its own connection */
export function sshProfileTarget (ssh: SSHLike, host: string): ShellTarget {
    if (!profileIds.has(ssh)) {
        profileIds.set(ssh, nextProfileId++)
    }
    return {
        kind: 'ssh-profile',
        key: `ssh-profile:${profileIds.get(ssh)}`,
        host,
        exec: (command, timeoutMs = EXEC_TIMEOUT_MS) => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`${host} did not answer in time`)), timeoutMs)
            ssh.openExecChannel(command).then(channel => {
                let output = ''
                channel.data$.subscribe(data => output += Buffer.from(data).toString('utf-8'))
                channel.closed$.subscribe(() => {
                    clearTimeout(timer)
                    resolve(output.trim())
                })
            }, err => {
                clearTimeout(timer)
                reject(err)
            })
        }),
        spawn: argv => {
            const dataFns: ((chunk: string) => void)[] = []
            const exitFns: ((code: number|null, reason: string) => void)[] = []
            const decoder = new TextDecoder()
            const queued: string[] = []
            let channel: Awaited<ReturnType<SSHLike['openExecChannel']>>|null = null
            let gone = false
            const exit = (reason: string) => {
                if (!gone) {
                    gone = true
                    exitFns.forEach(fn => fn(null, reason))
                }
            }
            ssh.openExecChannel(argv.map(shellQuote).join(' ')).then(ch => {
                channel = ch
                ch.data$.subscribe(data => {
                    const text = decoder.decode(data, { stream: true })
                    dataFns.forEach(fn => fn(text))
                })
                ch.closed$.subscribe(() => exit('channel closed'))
                queued.splice(0).forEach(text => ch.write(Buffer.from(text, 'utf-8')))
            }, err => exit(err.message ?? String(err)))
            return {
                write: text => channel ? channel.write(Buffer.from(text, 'utf-8')) : queued.push(text),
                onData: fn => dataFns.push(fn),
                onExit: fn => exitFns.push(fn),
                kill: () => {
                    channel?.close()
                    exit('killed')
                },
            }
        },
        alive: () => true,
    }
}

/**
 * Connection sharing for our own side connections, unless ~/.ssh/config
 * already sets ControlMaster (then we ride the pane's own master, if it is
 * one, rather than override the user's choice). Without it every tmux
 * command would be a fresh login.
 */
async function controlOptions (sshArgs: string[], env: typeof process.env, cwd: string|undefined): Promise<string[]> {
    let config = ''
    try {
        config = await runLocal([...sshArgs.slice(0, 1), '-G', ...sshArgs.slice(1)], env, cwd, EXEC_TIMEOUT_MS, code => code !== 0)
    } catch {
        return []
    }
    if (!/^controlmaster false$/m.test(config)) {
        return []
    }
    const uid = os.userInfo().uid
    const dir = path.join(os.tmpdir(), `tabby-gamepad-ssh-${uid}`)
    try {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch {
        return []
    }
    // %C: hash of host, port and user; short enough for a socket path
    return ['-o', 'ControlMaster=auto', '-o', `ControlPath=${dir}/%C`, '-o', 'ControlPersist=120']
}

/**
 * An `ssh` running in the foreground of a local pane: a second ssh with the
 * same options, environment (agent socket) and folder reaches the same host.
 * With ControlMaster in ~/.ssh/config it rides the pane's connection instead
 * of logging in again.
 */
async function newSshCommandTarget (pid: number, key: string, cmdline: string[]): Promise<ShellTarget|null> {
    const [environ, cwd, exe] = await Promise.all([
        fs.readFile(`/proc/${pid}/environ`, 'utf-8').then(readNulList, () => null),
        fs.readlink(`/proc/${pid}/cwd`).catch(() => undefined),
        fs.readlink(`/proc/${pid}/exe`).catch(() => null),
    ])
    if (!environ) {
        return null
    }
    // The very binary the pane runs: a bare "ssh" looked up again could find another one
    const argv = [exe && path.basename(exe) === 'ssh' ? exe : cmdline[0], ...cmdline.slice(1)]
    const parsed = parseSshArgs(argv.slice(1))
    if (!parsed || parsed.noShell) {
        return null
    }
    const env: typeof process.env = {}
    for (const entry of environ) {
        const eq = entry.indexOf('=')
        if (eq > 0) {
            env[entry.slice(0, eq)] = entry.slice(eq + 1)
        }
    }
    const base = [
        argv[0], ...parsed.options,
        ...await controlOptions([argv[0], ...parsed.options, '--', parsed.destination], env, cwd),
        '-T',
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        '-o', 'ClearAllForwardings=yes',
        '-o', 'LogLevel=ERROR',
        '--', parsed.destination,
    ]
    const host = parsed.destination.replace(/^.*@/, '')
    return {
        kind: 'ssh-command',
        key,
        host,
        // 255 = ssh itself failed (couldn't connect or log in)
        exec: (command, timeoutMs = EXEC_TIMEOUT_MS) => runLocal([...base, command], env, cwd, timeoutMs, code => code === 255),
        spawn: words => childHelper(spawn(base[0], [...base.slice(1), words.map(shellQuote).join(' ')], { env, cwd, stdio: ['pipe', 'pipe', 'ignore'] })),
        alive: () => existsSync(`/proc/${pid}`),
    }
}

/** Targets for ssh processes seen before (the check runs every 1.5 s in tmux mode) */
const sshCommandTargets = new Map<string, ShellTarget|null>()

/** The target for an ssh process, built once per process and command line */
async function sshCommandTarget (pid: number): Promise<ShellTarget|null> {
    const cmdline = await fs.readFile(`/proc/${pid}/cmdline`, 'utf-8').then(readNulList, () => null)
    if (!cmdline) {
        return null
    }
    const key = `ssh-command:${pid}:${cmdline.join('\0')}`
    if (!sshCommandTargets.has(key)) {
        for (const [oldKey, old] of sshCommandTargets) {
            if (!old?.alive()) {
                sshCommandTargets.delete(oldKey)
            }
        }
        sshCommandTargets.set(key, await newSshCommandTarget(pid, key, cmdline))
    }
    return sshCommandTargets.get(key)!
}

/** The foreground `ssh` under a local shell (not ssh's own ProxyCommand/jump children), or null */
export async function findForegroundSsh (shellPid: number): Promise<number|null> {
    const { processes, children } = await readProcessTable()
    const foreground = processes.get(shellPid)?.tpgid
    const isSsh = (pid: number) => processes.get(pid)?.comm === 'ssh'
    return descendants(children, shellPid, isSsh)
        .find(pid => isSsh(pid) && processes.get(pid)!.pgrp === foreground) ?? null
}

/**
 * Where the pane's shell runs.
 * @param shellPid the local shell's PID (local panes)
 * @param ssh the session's SSH connection (Tabby SSH profile panes)
 */
export async function resolveTarget (shellPid: number|null, ssh: SSHLike|null, profileHost: string|null): Promise<ShellTarget|null> {
    if (ssh) {
        return sshProfileTarget(ssh, profileHost ?? 'the SSH host')
    }
    if (!shellPid) {
        return null
    }
    const sshPid = await findForegroundSsh(shellPid)
    const remote = sshPid ? await sshCommandTarget(sshPid) : null
    return remote ?? LOCAL_TARGET
}
