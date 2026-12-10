/**
 * Text copied in text mode (X), newest first, kept across restarts in
 * localStorage. Text copied in other apps joins when the clipboard is opened (Y).
 */

const STORAGE_KEY = 'tabby-gamepad-clipboard-history'
const MAX_ENTRIES = 30

function load (): string[] {
    try {
        const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
        return Array.isArray(value) ? value.filter(x => typeof x === 'string') : []
    } catch {
        return []
    }
}

export class ClipboardHistory {
    private entries: string[] = load()

    /** Moves text to the front (no duplicates) */
    add (text: string): void {
        if (!text) {
            return
        }
        this.entries = [text, ...this.entries.filter(x => x !== text)].slice(0, MAX_ENTRIES)
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.entries))
        } catch { }
    }

    list (): string[] {
        return [...this.entries]
    }
}

/** One-line tile label: line breaks shown as ⏎, long text cut */
export function clipLabel (text: string, max = 60): string {
    const flat = text.replace(/\r?\n/g, ' ⏎ ').replace(/\s+/g, ' ').trim()
    return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}
