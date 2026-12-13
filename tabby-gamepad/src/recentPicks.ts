/**
 * The last few files / folders picked from a completion menu, remembered per
 * folder listed (e.g. the five things you most recently picked in ~). Shown as
 * a "Recent" row above the menu's usual entries, which keep their place too.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export const MAX_RECENT = 5
/** Folders remembered; the least recently used are forgotten past this */
const MAX_FOLDERS = 300
export const RECENT_FILE = path.join(os.homedir(), '.config', 'tabby-gamepad', 'recent-picks.json')

/** Completion result types that are files or folders */
export function isFileType (type: string): boolean {
    return type === 'ProviderContainer' || type === 'ProviderItem'
}

/**
 * The folder a completion lists: the directory part of the word being
 * completed, resolved against the prompt's location. `cd Pro` in ~ lists ~,
 * `cd ~/Projects/se` lists ~/Projects. Prefixed with the host for SSH panes.
 * Null when the word is relative and the location is unknown.
 */
export function listedFolder (cwd: string|null, word: string, host?: string|null): string|null {
    const unquoted = word.replace(/^['"]/, '')
    const cut = Math.max(unquoted.lastIndexOf('/'), unquoted.lastIndexOf('\\'))
    const dir = cut >= 0 ? unquoted.slice(0, cut + 1) : ''
    let full: string
    if (/^([a-zA-Z]:)?[\\/]/.test(dir) || dir.startsWith('~')) {
        full = dir
    } else if (cwd) {
        full = cwd.replace(/[\\/]*$/, '/') + dir
    } else {
        return null
    }
    full = path.posix.normalize(full.replace(/\\/g, '/'))
    if (full.length > 1) {
        full = full.replace(/\/+$/, '')
    }
    return (host ? host + ':' : '') + full
}

export class RecentPicks {
    private data: Record<string, string[]>|null = null

    constructor (private file = RECENT_FILE) { }

    /** Newest first */
    get (folder: string): string[] {
        return this.load()[folder] ?? []
    }

    record (folder: string, label: string): void {
        const data = this.load()
        const list = [label, ...(data[folder] ?? []).filter(x => x !== label)].slice(0, MAX_RECENT)
        delete data[folder] // re-added last: key order is least → most recently used
        data[folder] = list
        const keys = Object.keys(data)
        for (const key of keys.slice(0, Math.max(0, keys.length - MAX_FOLDERS))) {
            delete data[key]
        }
        try {
            fs.mkdirSync(path.dirname(this.file), { recursive: true })
            fs.writeFileSync(this.file, JSON.stringify(data))
        } catch (err) {
            console.error('[gamepad] could not save recent picks', err)
        }
    }

    private load (): Record<string, string[]> {
        if (!this.data) {
            try {
                const parsed = JSON.parse(fs.readFileSync(this.file, 'utf-8'))
                this.data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
            } catch {
                this.data = {}
            }
        }
        return this.data!
    }
}
