/**
 * Command history for the terminal-mode B menu.
 *
 * A pane's own history is read off its scrollback: every "PS <cwd>> command"
 * line it shows. When there are none (fresh pane, Clear-Host), PSReadLine's
 * history file stands in; that one is shared by every PowerShell session.
 */

import { promises as fs } from 'fs'
import * as os from 'os'
import * as path from 'path'

const PROMPT = /^PS .+?> (.*)$/
const HISTORY_FILE = path.join(os.homedir(), '.local/share/powershell/PSReadLine/ConsoleHost_history.txt')
const MAX_FILE_ENTRIES = 300

interface XtermBuffer {
    buffer: { active: {
        length: number
        baseY: number
        cursorY: number
        getLine: (row: number) => { isWrapped: boolean, translateToString: (trimRight?: boolean) => string }|undefined
    } }
}

/** Oldest first, consecutive repeats collapsed */
function collapseRepeats (commands: string[]): string[] {
    return commands.filter((command, i) => command !== commands[i - 1])
}

/** Commands this pane has run, oldest first; the line being typed is left out */
export function readPaneCommands (xterm: XtermBuffer): string[] {
    const buffer = xterm.buffer.active
    const cursorRow = buffer.baseY + buffer.cursorY
    const commands: string[] = []
    let row = 0
    while (row < buffer.length) {
        // A long command wraps over several rows; stitch them back together
        const start = row
        let text = ''
        do {
            const next = buffer.getLine(row + 1)
            text += buffer.getLine(row)?.translateToString(!next?.isWrapped) ?? ''
            row++
        } while (row < buffer.length && buffer.getLine(row)?.isWrapped)

        const isCurrentLine = cursorRow >= start && cursorRow < row
        const command = PROMPT.exec(text)?.[1].trim()
        if (command && !isCurrentLine) {
            commands.push(command)
        }
    }
    return collapseRepeats(commands)
}

/** PSReadLine's saved history (all sessions), oldest first */
export async function readHistoryFile (): Promise<string[]> {
    let content = ''
    try {
        content = await fs.readFile(HISTORY_FILE, 'utf-8')
    } catch {
        return []
    }
    // A trailing backtick continues the command on the next line
    const commands: string[] = []
    let pending = ''
    for (const line of content.split(/\r?\n/)) {
        if (line.endsWith('`')) {
            pending += line.slice(0, -1) + '\n'
            continue
        }
        const command = (pending + line).trim()
        pending = ''
        if (command) {
            commands.push(command)
        }
    }
    return collapseRepeats(commands).slice(-MAX_FILE_ENTRIES)
}
