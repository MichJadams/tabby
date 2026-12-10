/**
 * tmux mode's checks: is tmux running in a pane, and is it installed where
 * that pane's shell runs (this machine, or the far end of an SSH session).
 */

import { execFile } from 'child_process'
import { constants, promises as fs } from 'fs'
import * as path from 'path'

/** Prints the first package manager found */
const PACKAGE_MANAGER_PROBE = 'for pm in apt-get dnf yum apk pacman zypper brew; do command -v $pm >/dev/null 2>&1 && { echo $pm; break; }; done'
const INSTALLED_PROBE = 'command -v tmux >/dev/null 2>&1 && echo yes || echo no'
const REMOTE_TIMEOUT_MS = 8000

const INSTALL_COMMANDS: Record<string, string> = {
    'apt-get': 'sudo apt-get install -y tmux',
    dnf: 'sudo dnf install -y tmux',
    yum: 'sudo yum install -y tmux',
    apk: 'sudo apk add tmux',
    pacman: 'sudo pacman -S --noconfirm tmux',
    zypper: 'sudo zypper install -y tmux',
    brew: 'brew install tmux',
}

/** Tabby's SSH session object (tabby-ssh SSHSession), the part used here */
export interface SSHLike {
    openExecChannel: (command: string) => Promise<{
        data$: { subscribe: (fn: (data: Uint8Array) => void) => unknown }
        closed$: { subscribe: (fn: () => void) => unknown }
        close: () => Promise<void>
    }>
}

interface XtermScreen {
    rows: number
    cols: number
    buffer: { active: {
        type: string
        baseY: number
        getLine: (row: number) => {
            translateToString: (trimRight?: boolean) => string
            getCell: (x: number) => { isBgDefault: () => boolean }|undefined
        }|undefined
    } }
}

/** PID of the tmux client (named "tmux" or "tmux: client") running under the shell, or null */
export async function findLocalTmuxClient (shellPid: number): Promise<number|null> {
    const children = new Map<number, number[]>()
    const names = new Map<number, string>()
    const entries = (await fs.readdir('/proc')).filter(x => /^\d+$/.test(x))
    await Promise.all(entries.map(async entry => {
        try {
            const stat = await fs.readFile(`/proc/${entry}/stat`, 'utf-8')
            // The name sits in parentheses and may itself contain spaces or ")"
            const close = stat.lastIndexOf(')')
            const name = stat.slice(stat.indexOf('(') + 1, close)
            const parent = parseInt(stat.slice(close + 2).split(' ')[1])
            const pid = parseInt(entry)
            names.set(pid, name)
            children.set(parent, [...children.get(parent) ?? [], pid])
        } catch {
            // Exited while we were looking
        }
    }))
    const queue = [...children.get(shellPid) ?? []]
    while (queue.length) {
        const pid = queue.shift()!
        if (names.get(pid)?.startsWith('tmux')) {
            return pid
        }
        queue.push(...children.get(pid) ?? [])
    }
    return null
}

/**
 * For SSH panes, where the remote processes can't be tied to the pane: tmux
 * draws on the alternate screen with a status bar on the bottom (or top) row,
 * coloured across the whole width - the default "[0] 0:bash*" or a themed one.
 */
export function screenShowsTmux (xterm: XtermScreen): boolean {
    const buffer = xterm.buffer.active
    if (buffer.type !== 'alternate') {
        return false
    }
    for (const row of [xterm.rows - 1, 0]) {
        const line = buffer.getLine(buffer.baseY + row)
        if (!line) {
            continue
        }
        if (/^\[[^\]]+\] \d+:/.test(line.translateToString(true))) {
            return true
        }
        let coloured = 0
        for (let x = 0; x < xterm.cols; x++) {
            if (line.getCell(x)?.isBgDefault() === false) {
                coloured++
            }
        }
        if (coloured >= xterm.cols * 0.9) {
            return true
        }
    }
    return false
}

export async function localTmuxInstalled (pathVariable: string): Promise<boolean> {
    for (const dir of pathVariable.split(':').filter(Boolean)) {
        try {
            await fs.access(path.join(dir, 'tmux'), constants.X_OK)
            return true
        } catch { }
    }
    return false
}

/** Runs a command on the SSH host on its own channel (nothing is typed into the pane) */
export function runRemote (ssh: SSHLike, command: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The SSH host did not answer in time')), REMOTE_TIMEOUT_MS)
        ssh.openExecChannel(command).then(channel => {
            let output = ''
            channel.data$.subscribe(data => {
                output += Buffer.from(data).toString('utf-8')
            })
            channel.closed$.subscribe(() => {
                clearTimeout(timer)
                resolve(output.trim())
            })
        }, err => {
            clearTimeout(timer)
            reject(err)
        })
    })
}

export async function remoteTmuxInstalled (ssh: SSHLike): Promise<boolean> {
    return await runRemote(ssh, INSTALLED_PROBE) === 'yes'
}

/** Runs tmux commands against the server and client a pane is showing */
export interface TmuxControl {
    run: (args: string[]) => Promise<string>
    /** The client's terminal, e.g. /dev/pts/4: names the client in -c options */
    clientTty: string
}

function shellQuote (value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * A local pane: the client's terminal is its stdin, and the server socket is
 * the default one under the TMUX_TMPDIR the pane's shell has (if any).
 */
export async function localTmuxControl (clientPid: number, shellPid: number): Promise<TmuxControl> {
    const clientTty = await fs.readlink(`/proc/${clientPid}/fd/0`)
    let tmuxTmpdir: string|undefined = undefined
    try {
        const environ = await fs.readFile(`/proc/${shellPid}/environ`, 'utf-8')
        tmuxTmpdir = environ.split('\0').find(x => x.startsWith('TMUX_TMPDIR='))?.slice('TMUX_TMPDIR='.length)
    } catch { }
    const env: Record<string, string|undefined> = { ...process.env, ...tmuxTmpdir ? { TMUX_TMPDIR: tmuxTmpdir } : {} }
    // Tabby itself is never inside tmux, but don't let a stray TMUX steer the target
    delete env.TMUX
    const run = (args: string[]) => new Promise<string>((resolve, reject) => {
        execFile('tmux', args, { env, timeout: 4000 }, (err, stdout, stderr) => {
            if (err) {
                reject(new Error(stderr.trim() || err.message))
            } else {
                resolve(stdout.trim())
            }
        })
    })
    return { run, clientTty }
}

/** An SSH pane: tmux runs on the host; the most recently active client is taken to be this pane */
export async function remoteTmuxControl (ssh: SSHLike): Promise<TmuxControl|null> {
    const run = (args: string[]) => runRemote(ssh, ['tmux', ...args].map(shellQuote).join(' ') + ' 2>&1')
    const clients = await run(['list-clients', '-F', '#{client_activity} #{client_tty}'])
    const latest = clients.split('\n')
        .map(line => line.split(' '))
        .filter(([activity, tty]) => /^\d+$/.test(activity) && tty)
        .sort((a, b) => parseInt(b[0]) - parseInt(a[0]))[0] as string[]|undefined
    return latest ? { run, clientTty: latest[1] } : null
}

export type SplitDirection = 'up' | 'down' | 'left' | 'right'

/**
 * A format expanded for this pane's client: its session, and that session's
 * active pane. (display-message from outside tmux would use the most recently
 * used session instead, which may be another one.)
 */
async function clientFormat (control: TmuxControl, format: string): Promise<string> {
    const output = await control.run(['list-clients', '-F', `#{client_tty}\t${format}`])
    const line = output.split('\n').find(x => x.startsWith(control.clientTty + '\t'))
    if (line === undefined) {
        throw new Error('this pane\'s tmux client has gone')
    }
    return line.slice(control.clientTty.length + 1)
}

/** The pane the client is looking at */
async function currentPane (control: TmuxControl): Promise<string> {
    return clientFormat(control, '#{pane_id}')
}

/** New pane on that side of the current one, starting in the same folder */
export async function splitPane (control: TmuxControl, direction: SplitDirection): Promise<void> {
    const flags = {
        down: ['-v'],
        up: ['-v', '-b'],
        right: ['-h'],
        left: ['-h', '-b'],
    }[direction]
    await control.run(['split-window', ...flags, '-t', await currentPane(control), '-c', '#{pane_current_path}'])
}

export async function selectPane (control: TmuxControl, direction: SplitDirection): Promise<void> {
    const flag = { up: '-U', down: '-D', left: '-L', right: '-R' }[direction]
    await control.run(['select-pane', '-t', await currentPane(control), flag])
}

/** Toggles zoom: the pane fills the window, or the layout comes back */
export async function toggleZoom (control: TmuxControl): Promise<void> {
    await control.run(['resize-pane', '-Z', '-t', await currentPane(control)])
}

export interface TmuxSession {
    name: string
    windows: number
    attached: number
    current: boolean
}

export async function listSessions (control: TmuxControl): Promise<TmuxSession[]> {
    const current = await clientFormat(control, '#{session_name}')
    const output = await control.run(['list-sessions', '-F', '#{session_windows}\t#{session_attached}\t#{session_name}'])
    return output.split('\n').filter(Boolean).map(line => {
        const [windows, attached, ...name] = line.split('\t')
        const joined = name.join('\t')
        return { name: joined, windows: parseInt(windows), attached: parseInt(attached), current: joined === current }
    })
}

export async function switchSession (control: TmuxControl, name: string): Promise<void> {
    // "=" makes tmux match the name exactly rather than as a prefix
    await control.run(['switch-client', '-c', control.clientTty, '-t', `=${name}`])
}

export async function killSession (control: TmuxControl, name: string): Promise<void> {
    await control.run(['kill-session', '-t', `=${name}`])
}

/** tmux names can't hold "." or ":"; spoken names come back with spaces and a full stop */
export function cleanSessionName (spoken: string): string {
    return spoken.trim().replace(/[.!?,;:]+/g, ' ').trim().replace(/\s+/g, '-')
}

export async function renameSession (control: TmuxControl, name: string, newName: string): Promise<void> {
    await control.run(['rename-session', '-t', `=${name}`, newName])
}

/** The command that installs tmux where the pane's shell runs, or null if no known package manager */
export async function installCommand (ssh: SSHLike|null): Promise<string|null> {
    const manager = ssh
        ? await runRemote(ssh, PACKAGE_MANAGER_PROBE)
        : await new Promise<string>(resolve => execFile('sh', ['-c', PACKAGE_MANAGER_PROBE], (_err, stdout) => resolve(stdout.trim())))
    return INSTALL_COMMANDS[manager] ?? null
}
