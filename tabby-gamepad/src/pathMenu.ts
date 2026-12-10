import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { MenuNode } from './menus'

/**
 * Reads PATH as the shell process received it, from /proc/<pid>/environ.
 * Falls back to Tabby's own PATH (which the shell inherited anyway).
 * Changes the shell makes to $env:PATH after it started are not visible here.
 */
export async function readShellPath (pid: number|null): Promise<string> {
    if (pid) {
        try {
            const environ = await fs.promises.readFile(`/proc/${pid}/environ`, 'utf-8')
            const entry = environ.split('\0').find(x => x.startsWith('PATH='))
            if (entry) {
                return entry.slice('PATH='.length)
            }
        } catch { }
    }
    return process.env.PATH ?? ''
}

function isShadowed (name: string, earlierFolders: string[]): boolean {
    return earlierFolders.some(folder => {
        try {
            fs.accessSync(path.join(folder, name), fs.constants.X_OK)
            return true
        } catch {
            return false
        }
    })
}

/** Files in `folder` the current user can execute, sorted by name */
async function listRunnables (folder: string, earlierFolders: string[]): Promise<MenuNode[]> {
    const entries = await fs.promises.readdir(folder)
    const runnable = await Promise.all(entries.map(async name => {
        const full = path.join(folder, name)
        try {
            // stat follows symlinks, so linked programs count as files
            if (!(await fs.promises.stat(full)).isFile()) {
                return null
            }
            await fs.promises.access(full, fs.constants.X_OK)
            return name
        } catch {
            return null
        }
    }))
    return runnable
        .filter((name): name is string => name !== null)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
        .map(name => ({
            label: name,
            // A same-named program earlier in PATH would win, so spell out the full path
            getInsert: () => isShadowed(name, earlierFolders) ? path.join(folder, name) : name,
        }))
}

function shortenFolder (folder: string): string {
    const home = os.homedir()
    let label = folder.startsWith(home) ? '~' + folder.slice(home.length) : folder
    if (label.length > 24) {
        label = '…/' + label.split('/').slice(-2).join('/')
    }
    return label
}

/** Root menu: one entry per existing, distinct PATH folder, in PATH order */
export async function buildPathMenu (pathVariable: string): Promise<MenuNode> {
    const folders: string[] = []
    const seen = new Set<string>()
    for (const entry of pathVariable.split(path.delimiter)) {
        if (!entry) {
            continue
        }
        try {
            const real = await fs.promises.realpath(entry)
            if (seen.has(real) || !(await fs.promises.stat(real)).isDirectory()) {
                continue
            }
            seen.add(real)
            folders.push(entry)
        } catch {
            // Missing folders are common in PATH; skip them
        }
    }

    return {
        label: 'PATH',
        children: folders.map((folder, i) => ({
            label: shortenFolder(folder),
            title: folder,
            load: async () => listRunnables(folder, folders.slice(0, i)),
        })),
    }
}
