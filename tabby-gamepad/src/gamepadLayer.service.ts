import { Injectable, NgZone } from '@angular/core'
import { AppService, BaseTabComponent, CommandService, ConfigService, PlatformService, ProfilesService, SplitTabComponent } from 'tabby-core'
import { BaseTerminalTabComponent } from 'tabby-terminal'

import { ClipboardHistory, clipLabel } from './clipboardHistory'
import { CompletionMatch, PowerShellCompleter, readPromptLine } from './completion'
import { RecentPicks, isFileType, listedFolder } from './recentPicks'
import { Dictation, resolveApiKey } from './dictation'
import { Direction, GridMenu } from './gridMenu'
import { RadialMenu } from './radialMenu'
import { MenuNode, SHELL_MENU } from './menus'
import { readHistoryFile, readPaneCommands } from './history'
import { SplitDirection, TmuxControl, cleanSessionName, findLocalTmuxClient, installCommand, killSession, listSessions, localTmuxControl, localTmuxInstalled, remoteTmuxControl, remoteTmuxInstalled, renameSession, screenShowsTmux, selectPane, splitPane, switchSession, toggleZoom } from './tmux'
import { SSHLike, ShellTarget, resolveTarget } from './target'
import { buildPathMenu, readShellPath } from './pathMenu'
import { Rearrange } from './rearrange'
import { SSHGamepadForwarder } from './sshForward'

/*
 * Gamepad layer. Only reacts while the Tabby window has focus.
 *
 * Right stick, any time: pushing it opens the mode ring (Shell up, Text right,
 * Terminal left); let go to choose what it points at, B cancels.
 * Start toggles pass through and back to the previous mode. Modes:
 *
 * Terminal (blue outline) - pane control
 *   left stick  → move focus to the neighbouring pane (one step per flick)
 *   D-pad       → split the focused pane, new pane on that side
 *   LT          → pane tools menu:
 *     Expand    → D-pad grows the focused pane that way (hold to keep growing),
 *                 stick moves to another pane, B or LT done
 *     Rearrange → Tabby's Ctrl+Shift view for the focused pane: D-pad walks the
 *                 places it can go (the window's outer edges give a full-height /
 *                 full-width pane), LB/RB cycle through them all, A moves it, B cancels
 *   Y           → zoom: the focused pane fills the tab (again to restore)
 *   B           → this pane's command history, newest at the bottom; A types one, B closes
 *   X           → close the focused pane
 *   RB          → Enter in the focused pane (not while a pane tool is open: Rearrange uses RB)
 *   hold LB     → tab bar: the tab strip lights up and the current tab is outlined, then
 *     left stick / D-pad left/right → move the outline (hold to keep going, wraps)
 *     A         → new tab (default profile); the outline moves to it
 *     X         → "Close tab?" for the outlined tab; A closes it, B keeps it
 *     B         → cancel: stay on the current tab
 *     release LB → switch to the outlined tab
 *   A           → Profiles & connections (grouped as in settings); A again opens one in a new tab
 *
 * Shell (yellow outline) - build commands
 *   D-pad right → command categories (Files & Data, ...; see menus.ts)
 *   D-pad down  → PATH browser: folders, then the runnable files in one
 *   D-pad left  → aliases (Get-Alias)
 *   D-pad up    → functions, grouped by session/$PROFILE and module
 *   X           → tab completions for the text on the prompt line (see completion.ts)
 *   LT          → accept the grey inline suggestion after the cursor (PSReadLine's
 *                 prediction from history; fish / zsh-autosuggestions work the same way)
 *   RB          → Enter (same as text mode)
 *   In a menu: A opens a submenu / types the entry, B goes back.
 *
 * Text (green outline) - edit the prompt line
 *   D-pad left/right → move the cursor (hold RT: by word)
 *   D-pad up/down    → start / end of the line
 *   RB               → Enter
 *   hold LT          → select what the cursor moves over
 *   B                → backspace, or delete the selection
 *   X / Y            → copy the selection / clipboard history (A pastes)
 *   hold View        → push to talk: Deepgram speech to text, typed at the cursor on release
 *                      (in pass through too: pasted into the focused pane, see pasteIntoPane)
 *
 * tmux (red outline) - checks the focused pane (local: its processes;
 *   SSH: tmux's screen) every 1.5 s. No tmux: a New button (A starts tmux in
 *   the pane), plus Install when tmux is missing there (types the install
 *   command for the system's package manager into the pane).
 *   With tmux running (commands go to tmux itself, so a remapped prefix doesn't matter):
 *   D-pad → split-window on that side · stick → select-pane · Y → resize-pane -Z
 *   (zoom toggle) · A → sessions (A switches to one, B closes).
 *
 * Pass through (no outline, on Start) - the layer ignores everything except Start, so
 *   apps reading the controller themselves get it uncontested. In an SSH pane the
 *   controller is also streamed to the remote (see sshForward.ts), so Neovim there
 *   can read it as if the controller were plugged in on that machine. Start
 *   presses go to every remote, so their pause state flips in step with ours.
 *
 * Menus other than the mode picker are grids: left stick or D-pad steps, hold to
 * repeat (it speeds up).
 *
 * Start page (no tabs open, any mode): D-pad up/down highlights an entry, A opens it.
 * Selector lists (profiles, command palette...; any mode): D-pad/stick up/down move,
 * A = Enter, B = Escape. These take priority over everything else.
 * Other dialogs (e.g. the SSH host key prompt; any mode): D-pad/stick move between
 * the dialog's buttons, A presses the highlighted one, B = Escape (dismiss). These
 * come right after selector lists. A changed host key starts on the last button
 * (Disconnect), so a stray A can't accept it.
 *
 * Pane actions go through CommandService.runHotkey, the same code path as
 * the keyboard shortcuts.
 *
 * Button indices are the W3C "standard" mapping (Xbox layout). On a
 * PlayStation pad A/B/X are Cross/Circle/Square; on Nintendo they are B/A/Y.
 */

const BTN_A = 0
const BTN_B = 1
const BTN_X = 2
const BTN_Y = 3
const BTN_LB = 4
const BTN_RB = 5
const BTN_LT = 6
const BTN_RT = 7
const BTN_VIEW = 8
const BTN_START = 9
const BTN_DPAD_UP = 12
const BTN_DPAD_DOWN = 13
const BTN_DPAD_LEFT = 14
const BTN_DPAD_RIGHT = 15
const AXIS_LEFT_X = 0
const AXIS_LEFT_Y = 1
const AXIS_RIGHT_X = 2
const AXIS_RIGHT_Y = 3

/** Stick must pass PRESS to fire, and fall back under RELEASE before it can fire again */
const STICK_PRESS = 0.6
const STICK_RELEASE = 0.3
/** Analog triggers: how far counts as pulled */
const TRIGGER_THRESHOLD = 0.6

/** Held-input repeat for grid movement, in ms */
const REPEAT_DELAY = 350
const REPEAT_INTERVAL = 90
const REPEAT_FAST_AFTER = 1500
const REPEAT_FAST_INTERVAL = 35

const TERMINAL_ACCENT = 'var(--theme-primary, #4a9eff)'
const TERMINAL_ACCENT_TEXT = 'var(--theme-primary-fg, #fff)'
const SHELL_ACCENT = '#f2c12e'
const SHELL_ACCENT_TEXT = '#1d1d1d'
const TEXT_ACCENT = '#3ecf8e'
const TEXT_ACCENT_TEXT = '#0f2419'
const TMUX_ACCENT = '#e5484d'
const TMUX_ACCENT_TEXT = '#fff'

/** tmux mode re-checks the focused pane this often */
const TMUX_CHECK_MS = 1500
/** How long an "is tmux installed" answer is trusted (a no is re-asked sooner) */
const TMUX_INSTALLED_TTL_MS = 60000
const TMUX_NOT_INSTALLED_TTL_MS = 5000

type Mode = 'off' | 'terminal' | 'shell' | 'text' | 'tmux' | 'passthrough'

/** The mode ring, clockwise from the top; pass through is on Start instead */
const PICKER_ITEMS: { mode: Mode, label: string }[] = [
    { mode: 'shell', label: 'Shell' },
    { mode: 'text', label: 'Text' },
    { mode: 'tmux', label: 'tmux' },
    { mode: 'terminal', label: 'Terminal' },
]

const MODE_CLASSES: Record<Mode, string|null> = {
    off: null,
    terminal: 'tabby-gamepad-terminal',
    shell: 'tabby-gamepad-shell',
    text: 'tabby-gamepad-text',
    tmux: 'tabby-gamepad-tmux',
    passthrough: null,
}

/** Body class while terminal mode's tab bar (LB) is active */
const TAB_BAR_CLASS = 'tabby-gamepad-tabbar'
/** The tab header the stick has moved to while LB is held */
const TAB_HIGHLIGHT_CLASS = 'tabby-gamepad-tab-highlight'
/** Root label of the close confirmation, so the pill can show its own hint */
const CLOSE_TAB_MENU = 'Close tab?'

const START_PAGE_ENTRIES = 'start-page .list-group-item'
const START_PAGE_HIGHLIGHT = 'tabby-gamepad-start-highlight'
const MODAL_HIGHLIGHT = 'tabby-gamepad-modal-highlight'

const DPAD_DIRECTIONS: [number, Direction][] = [
    [BTN_DPAD_UP, 'up'],
    [BTN_DPAD_DOWN, 'down'],
    [BTN_DPAD_LEFT, 'left'],
    [BTN_DPAD_RIGHT, 'right'],
]

interface PadSnapshot {
    /** Went down this frame */
    pressed: (button: number) => boolean
    /** Is down */
    held: (button: number) => boolean
    x: number
    y: number
    rightX: number
    rightY: number
    /** Current stick direction (with hysteresis), or null when centred */
    direction: Direction|null
    /** Edge-detected stick flick, or null */
    flick: Direction|null
}

function isTrigger (button: number): boolean {
    return button === BTN_LT || button === BTN_RT
}

/**
 * @returns the pushed direction, null when centred, or undefined when the
 * stick sits between the release and press thresholds (no change)
 */
function readStick (x: number, y: number): Direction|null|undefined {
    const magnitude = Math.hypot(x, y)
    if (magnitude < STICK_RELEASE) {
        return null
    }
    if (magnitude < STICK_PRESS) {
        return undefined
    }
    if (Math.abs(x) > Math.abs(y)) {
        return x > 0 ? 'right' : 'left'
    }
    return y > 0 ? 'down' : 'up'
}

/** Keys sent to the shell's line editor (PSReadLine's Emacs mode on Linux, bash's readline alike) */
const KEY_LEFT = '\x1b[D'
const KEY_RIGHT = '\x1b[C'
const KEY_WORD_LEFT = '\x1bb' // Alt+B; Ctrl+Left is unbound in Emacs mode
const KEY_WORD_RIGHT = '\x1bf' // Alt+F
const KEY_HOME = '\x1b[H'
const KEY_END = '\x1b[F'
const KEY_BACKSPACE = '\x7f'
const KEY_DELETE = '\x1b[3~'

interface BufferPosition { x: number, y: number }

/**
 * Folders get a trailing / (inside any closing quote) so X again lists
 * their contents; everything else gets a space, ready for the next argument.
 */
function completionKeystrokes (text: string, type: string): string {
    if (type !== 'ProviderContainer') {
        return text + ' '
    }
    const quote = /['"]$/.exec(text)?.[0]
    if (quote) {
        return text.endsWith('/' + quote) ? text : text.slice(0, -1) + '/' + quote
    }
    return text.endsWith('/') ? text : text + '/'
}

/** The parts of xterm.js text mode uses */
interface XtermSelection {
    cols: number
    buffer: { active: { cursorX: number, cursorY: number, baseY: number } }
    select: (column: number, row: number, length: number) => void
    clearSelection: () => void
    getSelection: () => string
}

/** Cursor position in buffer rows (scrollback included), so it survives scrolling */
function cursorPosition (xterm: XtermSelection): BufferPosition {
    const buffer = xterm.buffer.active
    return { x: buffer.cursorX, y: buffer.baseY + buffer.cursorY }
}

/** Highlights the cells between two positions (either order) and returns their text */
function selectBetween (xterm: XtermSelection, a: BufferPosition, b: BufferPosition): string {
    const offset = (p: BufferPosition) => p.y * xterm.cols + p.x
    const [start, end] = offset(a) <= offset(b) ? [a, b] : [b, a]
    const length = offset(end) - offset(start)
    if (length <= 0) {
        xterm.clearSelection()
        return ''
    }
    xterm.select(start.x, start.y, length)
    return xterm.getSelection()
}

@Injectable({ providedIn: 'root' })
export class GamepadLayerService {
    mode: Mode = 'off'

    private started = false
    private previousButtons = new Map<number, number[]>()
    private stickDirection = new Map<number, Direction|null>()
    private repeatState = new Map<string, { since: number, last: number }>()
    private indicator: HTMLElement|null = null
    /** One-off message shown in the pill until the next state change */
    private notice: string|null = null
    private noticeTimer: any = null
    /** One background PowerShell per place panes run (this machine, each SSH connection) */
    private completers = new Map<string, PowerShellCompleter>()
    private recentPicks = new RecentPicks()
    /** Terminal mode: Expand or Rearrange, picked from the LT menu, until B */
    private paneTool: 'expand' | Rearrange | null = null
    /** Terminal mode: LB is held, so control is on the tab strip */
    private tabBar = false
    /** The outlined tab (switched to when LB is let go), and where it was, for when it closes */
    private tabHighlight: BaseTabComponent|null = null
    private tabHighlightIndex = 0
    /** A: new tab requested with this many tabs open; outline it once it appears */
    private tabBarNewFrom: number|null = null

    private picker: RadialMenu|null = null
    private rightStickCentred = true
    /** tmux mode: what the last check of the focused pane found */
    private tmux: {
        checking: boolean
        checkedAt: number
        /** Don't pop the New/Install buttons back up before this (a command is running) */
        quietUntil: number
        running: boolean|null
        installed: boolean|null
        /** Where the pane's shell runs; host is null when that's here */
        host: string|null
        target: ShellTarget|null
        /** Local panes: the tmux client process, so commands reach the right client */
        clientPid: number|null
        shellPid: number|null
        /** Resolved on first use while tmux keeps running in the same pane */
        control: TmuxControl|null
    } = this.freshTmuxState()

    /** Streams the controller to remote programs over the focused pane's SSH connection */
    private sshForwarder = new SSHGamepadForwarder(
        () => this.config.store.gamepad.sshForwardPort,
        (message, error) => error ? console.warn(message, error) : console.info(message),
    )

    /** "Is tmux installed" answers per local shell PID or SSH connection */
    private tmuxInstalled = new Map<string, { installed: boolean, at: number }>()
    /** The mode to go back to when Start turns pass through off */
    private modeBeforePassThrough: Mode = 'off'
    /** Open menu levels, root first */
    private menuPath: MenuNode[] = []
    private menuItems: MenuNode[] = []
    /** Highlighted entry at each open level, so B returns to where you were */
    private menuHighlights: number[] = []
    private menu: GridMenu|null = null
    /** A new grid ignores movement until the stick and D-pad are released */
    private gridArmed = false
    /** Bumped on every menu change so a slow folder read can't open a stale menu */
    private menuGeneration = 0
    /** Highlighted entry on the start page, or null when it isn't showing */
    private startPageIndex: number|null = null
    /** The dialog the controller is driving, and which of its buttons is highlighted */
    private modal: HTMLElement|null = null
    private modalIndex = 0
    /** Text mode: where the cursor was when LT went down, while LT is held */
    private selectionAnchor: BufferPosition|null = null
    /** Text mode: the selected text, kept after LT is released so X can copy it */
    private selectedText = ''
    /** Text mode: the cursor sits after the selection (moved right) rather than before it */
    private selectionForward = true
    private clipboard = new ClipboardHistory()
    /** Text mode push to talk, from View going down until the transcript is typed */
    private talk: {
        released: boolean
        finished: boolean
        dictation: Dictation|null
        heard: string
        /** What happens with the transcript: typed at the cursor, or e.g. a session's new name */
        deliver: (text: string) => void
        /** "release View to …" */
        purpose: string
    }|null = null

    /** Names behind the rows of the tmux session list */
    private menuSessionNames: string[] = []
    /** tmux session list: X was pressed once on this session; a second press soon kills it */
    private tmuxKillArmed: { name: string, until: number }|null = null

    constructor (
        private app: AppService,
        private commands: CommandService,
        private zone: NgZone,
        private platform: PlatformService,
        private config: ConfigService,
        private profiles: ProfilesService,
    ) { }

    start (): void {
        if (this.started || !('getGamepads' in navigator)) {
            return
        }
        this.started = true
        // Polling every frame inside Angular's zone would trigger change detection 60×/s
        this.zone.runOutsideAngular(() => requestAnimationFrame(this.tick))
    }

    private tick = (now: number): void => {
        requestAnimationFrame(this.tick)
        const focused = document.hasFocus()
        const pads = navigator.getGamepads()

        for (const pad of pads) {
            if (!pad) {
                continue
            }
            const snapshot = this.snapshot(pad)
            // Input is still tracked while unfocused so a held button
            // doesn't fire the moment the window regains focus
            if (focused) {
                this.handle(snapshot, now)
            }
        }

        if (this.config.store.gamepad.sshForward) {
            const ssh = (this.focusedTerminal()?.session as any)?.ssh
            this.sshForwarder.update(
                now,
                pads.find(p => p) ?? null,
                SSHGamepadForwarder.supports(ssh) ? ssh : null,
                focused,
                this.mode === 'passthrough',
            )
        }
    }

    private snapshot (pad: Gamepad): PadSnapshot {
        // Analog values so triggers can use their own threshold
        const values = pad.buttons.map((b, i) => isTrigger(i) ? b.value : b.pressed ? 1 : 0)
        const previous = this.previousButtons.get(pad.index) ?? []
        this.previousButtons.set(pad.index, values)
        const threshold = (i: number) => isTrigger(i) ? TRIGGER_THRESHOLD : 0.5

        const x = pad.axes[AXIS_LEFT_X] ?? 0
        const y = pad.axes[AXIS_LEFT_Y] ?? 0
        const previousDirection = this.stickDirection.get(pad.index) ?? null
        const reading = readStick(x, y)
        // Between the release and press thresholds the last direction holds (hysteresis)
        const direction = reading === undefined ? previousDirection : reading
        this.stickDirection.set(pad.index, direction)

        return {
            pressed: i => (values[i] ?? 0) >= threshold(i) && (previous[i] ?? 0) < threshold(i),
            held: i => (values[i] ?? 0) >= threshold(i),
            x,
            y,
            rightX: pad.axes[AXIS_RIGHT_X] ?? 0,
            rightY: pad.axes[AXIS_RIGHT_Y] ?? 0,
            direction,
            flick: direction && direction !== previousDirection ? direction : null,
        }
    }

    private handle (pad: PadSnapshot, now: number): void {
        // Checked first so letting go of View always ends the recording, whatever else is open
        if (this.talk && !this.talk.released && !pad.held(BTN_VIEW)) {
            this.talk.released = true
            this.finishTalking()
        }

        if (pad.pressed(BTN_START)) {
            this.togglePassThrough()
            return
        }
        if (this.mode === 'passthrough') {
            // View stays Tabby's even here: push to talk, pasted into the
            // focused pane, so an app (Neovim, local or over SSH) receives the
            // words as a paste rather than as keystrokes it would run
            if (pad.pressed(BTN_VIEW) && !this.talk && this.config.store.gamepad?.passThroughDictation !== false) {
                this.startTalking(text => this.pasteIntoPane(text), 'paste it')
            }
            return
        }

        // Right stick, any time: pushing it opens the mode ring, it points while
        // held, and letting go picks. Pushes only count from centre, so a
        // cancelled ring doesn't reopen until the stick has been let go.
        const rightStick = Math.hypot(pad.rightX, pad.rightY)
        if (this.picker) {
            this.picker.point(pad.rightX, pad.rightY)
            if (pad.pressed(BTN_B)) {
                this.closePicker()
            } else if (rightStick < STICK_RELEASE) {
                const choice = this.picker.highlighted === null ? null : PICKER_ITEMS[this.picker.highlighted].mode
                this.closePicker()
                if (choice) {
                    this.setMode(choice)
                }
            }
            return
        }
        if (rightStick < STICK_RELEASE) {
            this.rightStickCentred = true
        } else if (rightStick > STICK_PRESS && this.rightStickCentred) {
            this.rightStickCentred = false
            this.openPicker()
            this.picker!.point(pad.rightX, pad.rightY)
            return
        }

        const selector = document.querySelector<HTMLElement>('selector-modal')
        if (selector) {
            this.handleSelector(selector, pad, now)
            return
        }

        // Any other dialog (ngb modal), e.g. the SSH host key prompt; the
        // newest one if they're stacked
        const modals = document.querySelectorAll<HTMLElement>('ngb-modal-window')
        const modal = modals.length ? modals[modals.length - 1] : null
        if (modal) {
            this.handleModal(modal, pad, now)
            return
        }
        this.modal = null

        // Tabby shows its start page when no tabs are open
        if (this.app.tabs.length === 0) {
            if (this.tabBar) {
                this.setTabBar(false)
            }
            this.handleStartPage(pad)
            return
        }
        this.clearStartPage()

        if (this.mode === 'terminal') {
            this.handleTerminalMode(pad, now)
        } else if (this.mode === 'shell') {
            this.handleShellMode(pad, now)
        } else if (this.mode === 'text') {
            this.handleTextMode(pad, now)
        } else if (this.mode === 'tmux') {
            this.handleTmuxMode(pad, now)
        }
    }

    /** Drives Tabby's keyboard-only selector list by sending it the keys it listens for */
    private handleSelector (selector: HTMLElement, pad: PadSnapshot, now: number): void {
        const send = (key: string) => this.zone.run(() => {
            selector.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
        })
        if (this.repeat('selector-up', pad.held(BTN_DPAD_UP) || pad.direction === 'up', now)) {
            send('ArrowUp')
        }
        if (this.repeat('selector-down', pad.held(BTN_DPAD_DOWN) || pad.direction === 'down', now)) {
            send('ArrowDown')
        }
        if (pad.pressed(BTN_A)) {
            send('Enter')
        } else if (pad.pressed(BTN_B)) {
            send('Escape')
        }
    }

    /** Steps through a dialog's buttons (footer first), A clicks, B dismisses */
    private handleModal (modal: HTMLElement, pad: PadSnapshot, now: number): void {
        const visible = (selector: string) => Array.from(modal.querySelectorAll<HTMLButtonElement>(selector))
            .filter(b => b.offsetParent !== null)
        let buttons = visible('.modal-footer button:not([disabled])')
        if (!buttons.length) {
            buttons = visible('button:not([disabled])')
        }
        if (modal !== this.modal) {
            this.modal = modal
            // A changed host key is flagged with a danger alert: start on the
            // safe choice (the last button, Disconnect)
            this.modalIndex = modal.querySelector('.alert-danger') ? Math.max(0, buttons.length - 1) : 0
        }
        if (buttons.length) {
            let index = Math.min(this.modalIndex, buttons.length - 1)
            const back = pad.held(BTN_DPAD_UP) || pad.held(BTN_DPAD_LEFT) || pad.direction === 'up' || pad.direction === 'left'
            const forward = pad.held(BTN_DPAD_DOWN) || pad.held(BTN_DPAD_RIGHT) || pad.direction === 'down' || pad.direction === 'right'
            if (this.repeat('modal-back', back, now)) {
                index = Math.max(0, index - 1)
            }
            if (this.repeat('modal-forward', forward, now)) {
                index = Math.min(buttons.length - 1, index + 1)
            }
            this.modalIndex = index
            // Re-applied every frame: Angular may re-render the buttons
            buttons.forEach((b, i) => b.classList.toggle(MODAL_HIGHLIGHT, i === index))
            if (pad.pressed(BTN_A)) {
                const button = buttons[index]
                this.zone.run(() => button.click())
                return
            }
        }
        if (pad.pressed(BTN_B)) {
            this.zone.run(() => {
                modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
            })
        }
    }

    private handleStartPage (pad: PadSnapshot): void {
        const entries = Array.from(document.querySelectorAll<HTMLElement>(START_PAGE_ENTRIES))
        if (!entries.length) {
            return
        }
        let index = Math.min(this.startPageIndex ?? 0, entries.length - 1)
        if (pad.pressed(BTN_DPAD_UP)) {
            index = Math.max(0, index - 1)
        }
        if (pad.pressed(BTN_DPAD_DOWN)) {
            index = Math.min(entries.length - 1, index + 1)
        }
        this.startPageIndex = index
        // Re-applied every frame: Angular may re-render the list
        entries.forEach((entry, i) => entry.classList.toggle(START_PAGE_HIGHLIGHT, i === index))

        if (pad.pressed(BTN_A)) {
            const entry = entries[index]
            this.zone.run(() => entry.click())
        }
    }

    private clearStartPage (): void {
        if (this.startPageIndex === null) {
            return
        }
        this.startPageIndex = null
        document.querySelectorAll(`.${START_PAGE_HIGHLIGHT}`).forEach(x => x.classList.remove(START_PAGE_HIGHLIGHT))
    }

    private handleTerminalMode (pad: PadSnapshot, now: number): void {
        // Checked first: letting go of LB must always end the tab bar, even mid-confirmation
        if (this.tabBar) {
            this.handleTabBar(pad, now)
            return
        }
        if (pad.pressed(BTN_RB) && !this.paneTool) {
            // Enter in the focused pane, as in shell mode; an open history menu closes.
            // Not while a pane tool is open: Rearrange uses RB to cycle drop places
            this.closeMenu()
            this.typeIntoShell('\r')
            return
        }
        if (this.menu) {
            // Command history or connections: A types / opens, B goes back
            this.handleMenu(this.menu, pad, now)
            return
        }
        if (this.paneTool) {
            this.handlePaneTool(pad, now)
            return
        }
        if (pad.pressed(BTN_LB)) {
            this.setTabBar(true)
            return
        }
        if (pad.pressed(BTN_LT)) {
            this.openPaneToolsMenu()
            return
        }
        for (const [button, hotkey] of [
            [BTN_DPAD_DOWN, 'split-bottom'],
            [BTN_DPAD_LEFT, 'split-left'],
            [BTN_DPAD_RIGHT, 'split-right'],
            [BTN_DPAD_UP, 'split-top'],
        ] as [number, string][]) {
            if (pad.pressed(button)) {
                this.runHotkey(hotkey)
            }
        }
        for (const [button, hotkey] of [
            [BTN_X, 'close-pane'],
            // Toggles: the focused pane fills the tab, or the layout comes back
            [BTN_Y, 'pane-maximize'],
        ] as [number, string][]) {
            if (pad.pressed(button)) {
                this.runHotkey(hotkey)
            }
        }
        if (pad.pressed(BTN_B)) {
            this.openHistoryMenu()
            return
        }
        if (pad.pressed(BTN_A)) {
            this.openProfilesMenu()
            return
        }
        if (pad.flick) {
            this.runHotkey(`pane-nav-${pad.flick}`)
        }
    }

    private setTabBar (on: boolean): void {
        this.tabBar = on
        this.tabBarNewFrom = null
        if (on) {
            this.tabHighlight = this.app.activeTab
            this.tabHighlightIndex = Math.max(0, this.app.tabs.indexOf(this.app.activeTab!))
        } else {
            this.tabHighlight = null
            if (this.menu && this.menuPath[0]?.label === CLOSE_TAB_MENU) {
                this.closeMenu()
            }
        }
        document.body.classList.toggle(TAB_BAR_CLASS, on)
        this.paintTabHighlight()
        this.updateIndicator()
    }

    /** Outline the highlighted tab's header (tab-header elements follow app.tabs order) */
    private paintTabHighlight (): void {
        const index = this.tabHighlight ? this.app.tabs.indexOf(this.tabHighlight) : -1
        document.querySelectorAll('tab-header').forEach((header, i) => {
            header.classList.toggle(TAB_HIGHLIGHT_CLASS, i === index)
        })
    }

    /** Keeps the outline on an open tab: a new one from A, or a neighbour of a closed one */
    private syncTabHighlight (): void {
        const tabs = this.app.tabs
        if (this.tabBarNewFrom !== null && tabs.length > this.tabBarNewFrom) {
            this.tabBarNewFrom = null
            this.tabHighlight = this.app.activeTab
        }
        if (!this.tabHighlight || !tabs.includes(this.tabHighlight)) {
            this.tabHighlight = tabs[Math.min(this.tabHighlightIndex, tabs.length - 1)] ?? null
        }
        this.tabHighlightIndex = Math.max(0, tabs.indexOf(this.tabHighlight!))
    }

    /** Terminal mode while LB is held: the stick moves the outline, A adds a tab, X closes one */
    private handleTabBar (pad: PadSnapshot, now: number): void {
        this.syncTabHighlight()
        if (!pad.held(BTN_LB)) {
            const target = this.tabHighlight
            this.setTabBar(false)
            if (target) {
                this.zone.run(() => this.app.selectTab(target))
            }
            return
        }
        if (this.menu) {
            // "Close tab?": A closes, B keeps it; the outline stays put meanwhile
            this.handleMenu(this.menu, pad, now)
            this.paintTabHighlight()
            return
        }
        if (pad.pressed(BTN_B)) {
            // Cancel: stay where we are. LB has to be let go and pressed again to come back
            this.setTabBar(false)
            return
        }
        const tabs = this.app.tabs
        const left = pad.direction === 'left' || pad.held(BTN_DPAD_LEFT)
        const right = pad.direction === 'right' || pad.held(BTN_DPAD_RIGHT)
        let step = 0
        if (this.repeat('tabbar-left', left && !right, now)) {
            step = -1
        }
        if (this.repeat('tabbar-right', right && !left, now)) {
            step = 1
        }
        if (step && tabs.length) {
            this.tabHighlightIndex = (this.tabHighlightIndex + step + tabs.length) % tabs.length
            this.tabHighlight = tabs[this.tabHighlightIndex]
        }
        if (pad.pressed(BTN_A)) {
            this.tabBarNewFrom = tabs.length
            this.runHotkey('new-tab')
        } else if (pad.pressed(BTN_X) && this.tabHighlight) {
            this.confirmCloseTab(this.tabHighlight)
        }
        this.paintTabHighlight()
        // The tab count in the pill follows tabs opening, closing and moving
        this.updateIndicator()
    }

    private confirmCloseTab (tab: BaseTabComponent): void {
        if (tab.effectivelyPinned) {
            this.showNotice('This tab is pinned · unpin it to close it')
            return
        }
        const title = tab.customTitle || tab.title
        this.openMenu([{
            label: CLOSE_TAB_MENU,
            title: title ? `Close tab “${title}”?` : CLOSE_TAB_MENU,
            children: [{
                label: 'Close tab',
                // This prompt is the confirmation, so Tabby's own "still running" dialog
                // (which the controller can't answer) is skipped
                action: () => this.zone.run(() => {
                    this.app.closeTab(tab, false).catch(err => console.error('[gamepad] could not close tab', err))
                }),
            }],
        }])
    }

    private handleShellMode (pad: PadSnapshot, now: number): void {
        if (pad.pressed(BTN_RB)) {
            // Enter runs the line; a menu left open would offer stale choices
            this.closeMenu()
            this.typeIntoShell('\r')
            return
        }

        if (!this.menu) {
            if (pad.pressed(BTN_DPAD_RIGHT)) {
                this.openMenu([SHELL_MENU])
            } else if (pad.pressed(BTN_DPAD_DOWN)) {
                this.openPathMenu()
            } else if (pad.pressed(BTN_DPAD_LEFT)) {
                this.openAliasMenu()
            } else if (pad.pressed(BTN_DPAD_UP)) {
                this.openFunctionMenu()
            } else if (pad.pressed(BTN_X)) {
                this.openCompletions()
            } else if (pad.pressed(BTN_LT)) {
                this.acceptSuggestion()
            }
            return
        }
        this.handleMenu(this.menu, pad, now)
    }

    /** Stick/D-pad move, A opens a submenu or types the entry, B goes back */
    private handleMenu (menu: GridMenu, pad: PadSnapshot, now: number): void {
        this.moveInGrid(menu, pad, now)

        if (pad.pressed(BTN_A) && menu.highlighted !== null) {
            const node = this.menuItems[menu.highlighted]
            if (node.children !== undefined || node.load !== undefined) {
                this.openMenu([...this.menuPath, node], [...this.menuHighlights, menu.highlighted])
            } else if (node.action) {
                this.closeMenu()
                node.action()
            } else {
                this.closeMenu()
                const keys = node.getKeystrokes?.() ?? (node.getInsert?.() ?? node.insert ?? node.label) + ' '
                if (keys) {
                    this.typeIntoShell(keys)
                }
            }
        } else if (pad.pressed(BTN_B)) {
            const parent = this.menuPath.slice(0, -1)
            if (parent.length) {
                this.openMenu(parent, this.menuHighlights.slice(0, -1), this.menuHighlights[this.menuHighlights.length - 1])
            } else {
                this.closeMenu()
            }
        }
    }

    private handleTextMode (pad: PadSnapshot, now: number): void {
        if (pad.pressed(BTN_VIEW) && !this.talk) {
            this.startTalking()
        }
        if (pad.pressed(BTN_RB)) {
            // Enter, as in shell mode (RT is the word modifier here)
            this.closeMenu()
            this.typeIntoShell('\r')
            return
        }
        if (this.menu) {
            this.handleMenu(this.menu, pad, now)
            return
        }
        const xterm = this.focusedXterm()
        if (!xterm) {
            return
        }

        // LT held: everything the cursor moves over is selected, starting from here
        const selecting = pad.held(BTN_LT)
        if (selecting && !this.selectionAnchor) {
            this.selectionAnchor = cursorPosition(xterm)
            this.selectedText = ''
            xterm.clearSelection()
        } else if (!selecting) {
            this.selectionAnchor = null
        }

        const byWord = pad.held(BTN_RT)
        const moves: [string, boolean, string][] = [
            ['text-left', this.repeat('text-left', pad.held(BTN_DPAD_LEFT), now), byWord ? KEY_WORD_LEFT : KEY_LEFT],
            ['text-right', this.repeat('text-right', pad.held(BTN_DPAD_RIGHT), now), byWord ? KEY_WORD_RIGHT : KEY_RIGHT],
            ['text-home', pad.pressed(BTN_DPAD_UP), KEY_HOME],
            ['text-end', pad.pressed(BTN_DPAD_DOWN), KEY_END],
        ]
        for (const [, fire, keys] of moves) {
            if (fire) {
                if (!selecting) {
                    // Moving without LT drops the old selection
                    this.selectedText = ''
                    xterm.clearSelection()
                }
                this.typeIntoShell(keys)
            }
        }

        // The shell moves the cursor a moment after the keys arrive, so follow it every frame
        if (this.selectionAnchor) {
            const cursor = cursorPosition(xterm)
            this.selectedText = selectBetween(xterm, this.selectionAnchor, cursor)
            this.selectionForward = cursor.y > this.selectionAnchor.y || cursor.y === this.selectionAnchor.y && cursor.x >= this.selectionAnchor.x
        }

        if (pad.pressed(BTN_X)) {
            this.copySelection()
        } else if (pad.pressed(BTN_Y)) {
            this.openClipboardMenu()
        } else if (this.repeat('text-backspace', pad.held(BTN_B), now)) {
            this.backspace(xterm)
        }
    }

    private async startTalking (deliver = (text: string) => this.typeIntoShell(text), purpose = 'type it'): Promise<void> {
        const talk = { released: false, finished: false, dictation: null as Dictation|null, heard: '', deliver, purpose }
        this.talk = talk
        this.updateIndicator()

        const key = await resolveApiKey(this.config.store.gamepad?.deepgramApiKey)
        if (this.talk !== talk) {
            return
        }
        if (!key) {
            this.talk = null
            this.showNotice('No Deepgram API key · add one in Settings → Gamepad, or export DEEPGRAM_API_KEY')
            return
        }
        if (talk.released) {
            // Let go before anything was recorded
            this.talk = null
            this.updateIndicator()
            return
        }
        talk.dictation = new Dictation({
            apiKey: key.key,
            model: this.config.store.gamepad?.deepgramModel || 'nova-3',
            onText: text => {
                talk.heard = text
                if (this.talk === talk) {
                    this.updateIndicator()
                }
            },
        })
        try {
            await talk.dictation.start()
        } catch (err) {
            talk.dictation.cancel()
            if (this.talk === talk) {
                this.talk = null
                this.showNotice(`Microphone unavailable: ${err.message ?? err}`)
            }
            return
        }
        // released flips in handle() while the microphone was opening
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (talk.released) {
            this.finishTalking()
        }
    }

    /** View released: wait for Deepgram's final words and type them */
    private async finishTalking (): Promise<void> {
        const talk = this.talk
        if (!talk?.dictation || talk.finished) {
            return
        }
        talk.finished = true
        this.updateIndicator()
        let text = ''
        try {
            text = await talk.dictation.stop()
        } catch (err) {
            if (this.talk === talk) {
                this.talk = null
                this.showNotice(err.message ?? `${err}`)
            }
            return
        }
        if (this.talk !== talk) {
            return
        }
        this.talk = null
        if (text) {
            talk.deliver(text)
            this.updateIndicator()
        } else {
            this.showNotice('Nothing heard · hold View while you speak')
        }
    }

    private cancelTalking (): void {
        this.talk?.dictation?.cancel()
        this.talk = null
    }

    private openPaneToolsMenu (): void {
        this.openMenu([{
            label: 'Panes',
            title: 'Pane tools',
            children: [
                { label: 'Expand', action: () => this.startPaneTool('expand') },
                { label: 'Rearrange', action: () => this.startPaneTool('rearrange') },
            ],
        }])
    }

    private async startPaneTool (tool: 'expand' | 'rearrange'): Promise<void> {
        this.endPaneTool()
        if (tool === 'expand') {
            this.paneTool = 'expand'
            this.updateIndicator()
            return
        }
        const rearrange = await this.zone.run(() => Rearrange.start(this.app))
        if (typeof rearrange === 'string') {
            this.showNotice(rearrange)
        } else if (this.mode !== 'terminal' || this.paneTool) {
            // Something else happened while a zoomed pane settled
            rearrange.end()
        } else {
            this.paneTool = rearrange
            this.updateIndicator()
        }
    }

    private endPaneTool (): void {
        if (this.paneTool instanceof Rearrange) {
            const rearrange = this.paneTool
            this.zone.run(() => rearrange.end())
        }
        this.paneTool = null
        this.updateIndicator()
    }

    private handlePaneTool (pad: PadSnapshot, now: number): void {
        const tool = this.paneTool
        if (pad.pressed(BTN_B) || tool === 'expand' && pad.pressed(BTN_LT)) {
            this.endPaneTool()
            return
        }
        if (tool === 'expand') {
            for (const [button, direction] of DPAD_DIRECTIONS) {
                if (this.repeat(`expand-${direction}`, pad.held(button), now)) {
                    this.expandPane(direction)
                }
            }
            if (pad.flick) {
                this.runHotkey(`pane-nav-${pad.flick}`)
            }
            return
        }
        if (!tool?.valid) {
            // The tab or its panes changed under us
            this.endPaneTool()
            return
        }
        for (const [button, direction] of DPAD_DIRECTIONS) {
            if (this.repeat(`rearrange-${direction}`, pad.held(button), now)) {
                tool.move(direction)
            }
        }
        if (pad.flick) {
            tool.move(pad.flick)
        }
        if (pad.pressed(BTN_LB)) {
            tool.cycle(-1)
        }
        if (pad.pressed(BTN_RB)) {
            tool.cycle(1)
        }
        if (pad.pressed(BTN_A)) {
            this.paneTool = null
            this.zone.run(() => tool.drop())
            this.updateIndicator()
        }
    }

    /**
     * Grows the focused pane on one side, taking the room from its neighbour
     * there. Tabby's own resize (pane-increase-*) can't pick a side, so this
     * moves the ratios of the nearest split that has a neighbour on that side.
     */
    private expandPane (direction: Direction): void {
        const split = this.app.activeTab
        if (!(split instanceof SplitTabComponent)) {
            return
        }
        const focused = split.getFocusedTab()
        if (!focused) {
            return
        }
        // 'h' splits sit side by side, 'v' splits are stacked
        const orientation = direction === 'left' || direction === 'right' ? 'h' : 'v'
        const towardStart = direction === 'left' || direction === 'up'
        const step = this.config.store.terminal.paneResizeStep || 0.1
        const minimum = 0.05

        let child: any = focused
        let container = split.getParentOf(focused)
        while (container) {
            const index = container.children.indexOf(child)
            const neighbour = towardStart ? index - 1 : index + 1
            if (container.orientation === orientation && neighbour >= 0 && neighbour < container.children.length) {
                const delta = Math.min(step, container.ratios[neighbour] - minimum)
                if (delta <= 0) {
                    return
                }
                container.ratios[index] += delta
                container.ratios[neighbour] -= delta
                this.zone.run(() => split.layout())
                return
            }
            child = container
            container = split.getParentOf(container)
        }
        this.showNotice(`No pane ${{ left: 'to the left', right: 'to the right', up: 'above', down: 'below' }[direction]} to expand into`)
    }

    /**
     * Profiles & connections, grouped the way the settings page groups them
     * (Ungrouped first, your groups, then Built-in and Imported from .ssh/config).
     * A opens the profile in a new tab.
     */
    private async openProfilesMenu (): Promise<void> {
        const generation = ++this.menuGeneration
        const groups = await this.profiles.getProfileGroups({ includeNonUserGroup: true, includeProfiles: true })
        if (generation !== this.menuGeneration || this.mode !== 'terminal' || this.picker) {
            return
        }
        // Same order as Settings → Profiles & connections
        groups.sort((a, b) => a.name.localeCompare(b.name))
        groups.sort((a, b) => (a.id === 'built-in' || !a.editable ? 1 : 0) - (b.id === 'built-in' || !b.editable ? 1 : 0))
        groups.sort((a, b) => (a.id === 'ungrouped' ? 0 : 1) - (b.id === 'ungrouped' ? 0 : 1))

        const children: MenuNode[] = []
        for (const group of groups) {
            // Templates are starting points for new profiles, not something to open
            const profiles = (group.profiles ?? []).filter(p => !p.isTemplate)
            if (!profiles.length) {
                continue
            }
            children.push({
                label: `${group.name} (${profiles.length})`,
                title: `Profiles & connections · ${group.name}`,
                list: true,
                children: profiles.map(profile => {
                    const description = this.profiles.getDescription(profile)
                    return {
                        label: description ? `${profile.name}  ·  ${description}` : profile.name,
                        action: () => this.zone.run(() => {
                            this.profiles.launchProfile(profile).catch(err => console.error('[gamepad] could not open', profile.name, err))
                        }),
                    }
                }),
            })
        }
        if (!children.length) {
            this.showNotice('No profiles or connections yet')
            return
        }
        await this.openMenu([{ label: 'Profiles & connections', children }])
    }

    /** The focused pane's commands in one wide column, newest at the bottom and highlighted */
    private async openHistoryMenu (): Promise<void> {
        const xterm = (this.focusedTerminal()?.frontend as any)?.xterm
        if (!xterm) {
            return
        }
        const generation = ++this.menuGeneration
        let commands = readPaneCommands(xterm)
        let title = 'History · this pane'
        if (!commands.length) {
            commands = await readHistoryFile()
            title = 'History · all PowerShell sessions (nothing run in this pane yet)'
        }
        if (generation !== this.menuGeneration || this.mode !== 'terminal' || this.picker) {
            return
        }
        if (!commands.length) {
            this.showNotice('No command history yet')
            return
        }
        await this.openMenu([{
            label: 'History',
            title,
            list: true,
            startAtEnd: true,
            children: commands.map(command => ({ label: command, getKeystrokes: () => command })),
        }])
    }

    private freshTmuxState (): GamepadLayerService['tmux'] {
        return { checking: false, checkedAt: 0, quietUntil: 0, running: null, installed: null, host: null, target: null, clientPid: null, shellPid: null, control: null }
    }

    private handleTmuxMode (pad: PadSnapshot, now: number): void {
        if (!this.tmux.checking && now - this.tmux.checkedAt > TMUX_CHECK_MS) {
            this.checkTmux().catch(err => console.error('[gamepad] tmux check', err))
        }
        if (this.menu) {
            this.moveInGrid(this.menu, pad, now)
            const sessions = this.menuPath[0]?.label === 'Sessions'
            const name = this.menu.highlighted === null ? null : this.menuSessionNames[this.menu.highlighted]
            if (pad.pressed(BTN_A) && this.menu.highlighted !== null) {
                this.menuItems[this.menu.highlighted].action?.()
            } else if (sessions && pad.pressed(BTN_B)) {
                // The New / Install buttons stay while tmux is missing; the session list closes
                this.closeMenu()
            } else if (sessions && name && pad.pressed(BTN_X)) {
                this.killTmuxSession(name)
            } else if (sessions && name && pad.pressed(BTN_VIEW) && !this.talk) {
                this.startTalking(spoken => this.renameTmuxSession(name, spoken), `rename "${name}"`)
            }
            return
        }
        if (!this.tmux.running) {
            return
        }
        for (const [button, direction] of DPAD_DIRECTIONS) {
            if (pad.pressed(button)) {
                this.withTmux(control => splitPane(control, direction as SplitDirection))
            }
        }
        if (pad.flick) {
            const direction = pad.flick
            this.withTmux(control => selectPane(control, direction as SplitDirection))
        }
        if (pad.pressed(BTN_Y)) {
            this.withTmux(control => toggleZoom(control))
        }
        if (pad.pressed(BTN_A)) {
            this.withTmux(control => this.openTmuxSessions(control))
        }
    }

    /** Runs a tmux command for the focused pane's client; errors show in the pill */
    private withTmux (action: (control: TmuxControl) => Promise<void>): void {
        const run = async () => {
            const state = this.tmux
            if (!state.control) {
                if (state.clientPid && state.shellPid) {
                    state.control = await localTmuxControl(state.clientPid, state.shellPid)
                } else if (state.target && state.target.kind !== 'local') {
                    state.control = await remoteTmuxControl(state.target)
                }
            }
            if (!state.control) {
                this.showNotice('Could not find the tmux client for this pane')
                return
            }
            await action(state.control)
        }
        run().catch(err => {
            // A stale client (detached, server restarted) gets looked up again next time
            this.tmux.control = null
            this.showNotice(`tmux: ${err.message ?? err}`)
        })
    }

    /** X once arms, X again within 3 s kills */
    private killTmuxSession (name: string): void {
        const armed = this.tmuxKillArmed
        if (!armed || armed.name !== name || performance.now() > armed.until) {
            this.tmuxKillArmed = { name, until: performance.now() + 3000 }
            this.showNotice(`Press X again to kill session "${name}"`)
            return
        }
        this.tmuxKillArmed = null
        this.withTmux(async control => {
            await killSession(control, name)
            this.showNotice(`Killed session "${name}"`)
            await this.openTmuxSessions(control, this.menu?.highlighted ?? 0)
        })
    }

    private renameTmuxSession (name: string, spoken: string): void {
        const newName = cleanSessionName(spoken)
        if (!newName) {
            this.showNotice('Nothing heard · hold View and say the new name')
            return
        }
        this.withTmux(async control => {
            await renameSession(control, name, newName)
            this.showNotice(`Renamed "${name}" to "${newName}"`)
            await this.openTmuxSessions(control, this.menu?.highlighted ?? 0)
        })
    }

    /** @param highlight row to keep highlighted (after a kill or rename); default: the current session */
    private async openTmuxSessions (control: TmuxControl, highlight?: number): Promise<void> {
        const sessions = await listSessions(control)
        if (this.mode !== 'tmux') {
            return
        }
        if (!sessions.length) {
            this.closeMenu()
            return
        }
        this.menuSessionNames = sessions.map(x => x.name)
        const current = highlight !== undefined ? Math.min(highlight, sessions.length - 1) : sessions.findIndex(x => x.current)
        await this.openMenu([{
            label: 'Sessions',
            title: 'tmux sessions',
            list: true,
            children: sessions.map(session => ({
                label: `${session.current ? '● ' : ''}${session.name}  ·  ${session.windows} window${session.windows === 1 ? '' : 's'}${session.attached ? `  ·  ${session.attached} attached` : ''}`,
                action: () => {
                    this.closeMenu()
                    if (!session.current) {
                        this.withTmux(c => switchSession(c, session.name))
                    }
                },
            })),
        }], [], current >= 0 ? current : 0)
    }

    /** Looks at the focused pane, then shows or hides the New / Install buttons */
    private async checkTmux (): Promise<void> {
        const state = this.tmux
        state.checking = true
        try {
            const terminal = this.focusedTerminal()
            const pid = await this.focusedShellPID()
            const target = await this.focusedTarget()
            if (target?.kind === 'local' && pid) {
                const clientPid = await findLocalTmuxClient(pid)
                if (clientPid !== state.clientPid || pid !== state.shellPid) {
                    state.control = null
                }
                state.clientPid = clientPid
                state.shellPid = pid
                state.running = clientPid !== null
            } else if (target) {
                // The host's processes can't be tied to this pane: go by what's on screen
                const xterm = (terminal?.frontend as any)?.xterm
                if (target.key !== state.target?.key) {
                    state.control = null
                }
                state.clientPid = null
                state.shellPid = null
                state.running = xterm ? screenShowsTmux(xterm) : null
            } else {
                state.running = null
            }
            state.target = target
            state.host = target?.host ?? null
            // Local: per shell, since each pane's PATH decides; remote: per connection
            const key = target ? target.kind === 'local' ? `local:${pid}` : target.key : null

            if (key && !state.running) {
                const cached = this.tmuxInstalled.get(key)
                const ttl = cached?.installed ? TMUX_INSTALLED_TTL_MS : TMUX_NOT_INSTALLED_TTL_MS
                if (cached && Date.now() - cached.at < ttl) {
                    state.installed = cached.installed
                } else {
                    state.installed = target!.kind === 'local' ? await localTmuxInstalled(await readShellPath(pid)) : await remoteTmuxInstalled(target!)
                    this.tmuxInstalled.set(key, { installed: state.installed, at: Date.now() })
                    if (state.installed) {
                        // Just finished installing: no need to wait out the quiet period
                        state.quietUntil = 0
                    }
                }
            }
        } catch (err) {
            state.running = null
            this.showNotice(`Could not check for tmux: ${err.message ?? err}`)
        } finally {
            state.checking = false
            state.checkedAt = performance.now()
        }
        if (this.mode === 'tmux') {
            this.showTmuxButtons()
        }
    }

    private showTmuxButtons (): void {
        const state = this.tmux
        const wanted = state.running === false && performance.now() >= state.quietUntil
        const buttonsOpen = this.menu !== null && this.menuPath[0]?.label === 'tmux'
        if (!wanted) {
            if (buttonsOpen || state.running === false) {
                // Also drops a session list whose tmux has gone
                this.closeMenu()
            }
            return
        }
        const labels = state.installed === false ? ['New', 'Install'] : ['New']
        if (buttonsOpen && this.menuItems.map(x => x.label).join() === labels.join()) {
            return
        }
        const where = state.host ? `on ${state.host}` : 'here'
        this.openMenu([{
            label: 'tmux',
            title: state.installed === false ? `tmux isn't installed ${where}` : 'No tmux running in this pane',
            children: labels.map(label => ({
                label,
                dimmed: label === 'New' && state.installed === false,
                action: () => (label === 'New' ? this.newTmux() : this.installTmux()).catch(err => this.showNotice(`${err.message ?? err}`)),
            })),
        // Install is what will work, so start on it
        }], [], labels.length > 1 ? 1 : 0)
    }

    /** Clears the prompt line and starts tmux in the pane */
    private async newTmux (): Promise<void> {
        if (this.tmux.installed === false) {
            this.showNotice(`tmux isn't installed ${this.tmux.host ? 'on ' + this.tmux.host : 'here'} yet · choose Install`)
            return
        }
        this.closeMenu()
        this.tmux.quietUntil = performance.now() + 4000
        // End, then Ctrl+U: whatever was half-typed goes, so the line is just "tmux"
        this.typeIntoShell(KEY_END + '\x15' + 'tmux\r')
    }

    /** Types the install command for the pane's system (sudo may ask for a password there) */
    private async installTmux (): Promise<void> {
        this.showNotice('Finding the package manager…')
        if (!this.tmux.target) {
            return
        }
        const command = await installCommand(this.tmux.target)
        if (!command) {
            this.showNotice(`No known package manager ${this.tmux.host ? 'on ' + this.tmux.host : 'here'} · install tmux by hand`)
            return
        }
        this.closeMenu()
        // Leave the pane alone while it installs; the buttons come back if it fails
        this.tmux.quietUntil = performance.now() + 120000
        this.typeIntoShell(KEY_END + '\x15' + command + '\r')
        this.showNotice(`Installing: ${command} · type your password in the pane if sudo asks`)
    }

    /** Deletes the selection if there is one, otherwise the character before the cursor */
    private backspace (xterm: XtermSelection): void {
        const length = [...this.selectedText].length
        if (!length) {
            this.typeIntoShell(KEY_BACKSPACE)
            return
        }
        // The cursor is at one end of the selection: erase back from the end, or forward from the start
        this.typeIntoShell((this.selectionForward ? KEY_BACKSPACE : KEY_DELETE).repeat(length))
        this.selectionAnchor = null
        this.selectedText = ''
        xterm.clearSelection()
    }

    private copySelection (): void {
        const text = this.selectedText
        if (!text) {
            this.showNotice('Nothing selected · hold LT and move to select')
            return
        }
        this.platform.setClipboard({ text })
        this.clipboard.add(text)
        this.showNotice(`Copied ${text.length} character${text.length === 1 ? '' : 's'}: ${clipLabel(text, 40)}`)
    }

    /** Clipboard history; A pastes the entry the way Ctrl+Shift+V would */
    private openClipboardMenu (): void {
        // Whatever was copied elsewhere since joins the history first
        let current = ''
        try {
            current = this.platform.readClipboard()
        } catch { }
        if (current.trim()) {
            this.clipboard.add(current)
        }
        const entries = this.clipboard.list()
        if (!entries.length) {
            this.showNotice('Clipboard is empty · select with LT, copy with X')
            return
        }
        const terminal = this.focusedTerminal()
        this.openMenu([{
            label: 'Clipboard',
            title: 'Clipboard history · newest first',
            children: entries.map(text => ({
                label: clipLabel(text),
                getKeystrokes: () => {
                    // Tabby's own paste: bracketed paste, multi-line warning, settings
                    this.platform.setClipboard({ text })
                    this.clipboard.add(text)
                    this.zone.run(() => terminal?.paste())
                    return ''
                },
            })),
        }])
    }

    private moveInGrid (grid: GridMenu, pad: PadSnapshot, now: number): void {
        if (!this.gridArmed) {
            this.gridArmed = !pad.direction && !DPAD_DIRECTIONS.some(([button]) => pad.held(button))
            return
        }
        for (const direction of ['up', 'down', 'left', 'right'] as Direction[]) {
            if (this.repeat(`stick-${direction}`, pad.direction === direction, now)) {
                grid.move(direction)
            }
        }
        for (const [button, direction] of DPAD_DIRECTIONS) {
            if (this.repeat(`dpad-${direction}`, pad.held(button), now)) {
                grid.move(direction)
            }
        }
    }

    /** True on the first frame an input is held, then at a repeat rate that speeds up */
    private repeat (key: string, held: boolean, now: number): boolean {
        if (!held) {
            this.repeatState.delete(key)
            return false
        }
        const state = this.repeatState.get(key)
        if (!state) {
            this.repeatState.set(key, { since: now, last: now })
            return true
        }
        const heldFor = now - state.since
        const interval = heldFor > REPEAT_FAST_AFTER ? REPEAT_FAST_INTERVAL : REPEAT_INTERVAL
        if (heldFor >= REPEAT_DELAY && now - state.last >= interval) {
            state.last = now
            return true
        }
        return false
    }

    // --- modes and overlays ---

    private setMode (mode: Mode): void {
        this.mode = mode
        this.endPaneTool()
        this.setTabBar(false)
        this.tmux = this.freshTmuxState()
        // A message from the previous mode doesn't belong to this one
        this.notice = null
        this.selectionAnchor = null
        this.selectedText = ''
        this.cancelTalking()
        if (mode === 'text' || mode === 'passthrough') {
            // Looks the key up now (an interactive bash, the first time) so View starts quickly
            resolveApiKey(this.config.store.gamepad?.deepgramApiKey).catch(() => null)
        }
        if (mode === 'shell') {
            // Starts the helper for wherever this pane runs (here or its SSH host) ahead of the first X
            this.getCompleter().then(c => c?.warmUp(), () => null)
        }
        if (mode === 'passthrough') {
            this.clearStartPage()
            this.showNotice(this.config.store.gamepad?.passThroughDictation !== false
                ? 'PASS THROUGH · controller goes to your apps · hold View: dictate · Start: back'
                : 'PASS THROUGH · controller goes to your apps · Start: back')
        }
        this.closeMenu()
        for (const className of Object.values(MODE_CLASSES)) {
            if (className) {
                document.body.classList.toggle(className, className === MODE_CLASSES[mode])
            }
        }
        this.updateIndicator()
    }

    /** Start: into pass through, or back to the mode you were in */
    private togglePassThrough (): void {
        this.closePicker()
        if (this.mode === 'passthrough') {
            this.setMode(this.modeBeforePassThrough)
            this.showNotice('Pass through off · right stick: mode')
        } else {
            this.modeBeforePassThrough = this.mode
            this.setMode('passthrough')
        }
    }

    private openPicker (): void {
        this.closeMenu()
        const current = PICKER_ITEMS.findIndex(x => x.mode === this.mode)
        this.picker = new RadialMenu({
            title: 'Mode',
            items: PICKER_ITEMS.map(x => x.label),
            accent: TERMINAL_ACCENT,
            accentText: TERMINAL_ACCENT_TEXT,
            // Clockwise from 12 o'clock: Shell up, Text right, tmux down, Terminal left
            startAngle: 0,
            highlighted: current >= 0 ? current : null,
            scale: 0.5,
            // The push that opened the ring is already pointing somewhere
            armed: true,
        })
        this.updateIndicator()
    }

    private closePicker (): void {
        this.picker?.destroy()
        this.picker = null
        this.updateIndicator()
    }

    private async openPathMenu (): Promise<void> {
        const generation = ++this.menuGeneration
        const pathVariable = await readShellPath(await this.focusedShellPID())
        const root = await buildPathMenu(pathVariable)
        if (generation === this.menuGeneration && this.mode === 'shell' && !this.picker) {
            await this.openMenu([root])
        }
    }

    /**
     * @param highlights the entry chosen in each level above this one
     * @param restore entry to highlight (when coming back); defaults to the first
     */
    private async openMenu (path: MenuNode[], highlights: number[] = [], restore?: number): Promise<void> {
        const generation = ++this.menuGeneration
        const node = path[path.length - 1]
        let items: MenuNode[] = []
        try {
            items = node.children ?? await node.load?.() ?? []
        } catch (err) {
            console.error('[gamepad] could not load', node.title ?? node.label, err)
        }
        if (generation !== this.menuGeneration) {
            return
        }
        if (!items.length) {
            this.showNotice(node.children ? `${node.label} has no commands yet` : `Nothing to show in ${node.title ?? node.label}`)
            return
        }

        this.menu?.destroy()
        this.menuPath = path
        this.menuItems = items
        this.menuHighlights = highlights
        this.notice = null
        this.gridArmed = false
        const labels = items.map(x => x.label)
        this.menu = new GridMenu({
            title: node.title ?? node.label,
            items: labels,
            // Categories that exist but have nothing in them yet
            dimmed: items.map(x => x.dimmed === true || x.children?.length === 0),
            accent: { text: TEXT_ACCENT, terminal: TERMINAL_ACCENT, tmux: TMUX_ACCENT }[this.mode as string] ?? SHELL_ACCENT,
            accentText: { text: TEXT_ACCENT_TEXT, terminal: TERMINAL_ACCENT_TEXT, tmux: TMUX_ACCENT_TEXT }[this.mode as string] ?? SHELL_ACCENT_TEXT,
            highlighted: restore ?? (node.startAtEnd ? items.length - 1 : undefined),
            list: node.list,
            pinned: node.pinned,
        })
        this.updateIndicator()
    }

    private closeMenu (): void {
        this.menuGeneration++
        this.menu?.destroy()
        this.menu = null
        this.menuPath = []
        this.menuItems = []
        this.menuHighlights = []
        this.updateIndicator()
    }

    private updateIndicator (): void {
        const indicator = this.getIndicator()
        let text: string|null = null
        // Pill colour follows the mode (the picker uses the terminal colour)
        const accent = this.picker ? null : this.mode
        // The pane outline colour says which mode is on; the pill only carries
        // messages, the dictation state and menu hints
        if (this.picker) {
            text = null
        } else if (this.talk) {
            // The words aren't echoed here while you speak (distracting); they're typed on release
            text = this.talk.finished
                ? '🎙 Transcribing…'
                : `🎙 Listening… · release View to ${this.talk.purpose}`
        } else if (this.mode === 'terminal' && this.paneTool === 'expand') {
            text = this.notice ?? 'Expand · D-pad: grow the pane that way · stick: other pane · B / LT: done'
        } else if (this.mode === 'terminal' && this.paneTool instanceof Rearrange) {
            text = this.notice ?? `Rearrange “${this.paneTool.moving.title}” · D-pad: pick a spot · LB/RB: cycle (${this.paneTool.count}) · A: move here · B: cancel`
        } else if (this.mode === 'terminal' && this.tabBar) {
            const confirming = this.menu && this.menuPath[0]?.label === CLOSE_TAB_MENU
            text = this.notice ?? (confirming
                ? 'A: close the tab · B: keep it'
                : `Tabs (${this.tabHighlightIndex + 1} / ${this.app.tabs.length}) · stick: pick · A: new tab · X: close tab · B: cancel · release LB: go`)
        } else if (this.mode === 'tmux') {
            const sessions = this.menu && this.menuPath[0]?.label === 'Sessions'
            text = this.notice ?? (sessions ? 'A enter · X kill · hold View and say a new name: rename · B close' : null)
        } else if (this.menu) {
            const enter = { shell: ' · RB enter', text: ' · RB enter', terminal: ' · RB enter' }[this.mode as string] ?? ''
            text = this.notice ?? `${this.menuPath.map(x => x.label).join(' › ')} · stick/D-pad: move · A select · B back${enter}`
        } else {
            text = this.notice
        }
        indicator.hidden = text === null
        if (indicator.textContent !== (text ?? '')) {
            indicator.textContent = text ?? ''
        }
        indicator.classList.toggle('shell', accent === 'shell')
        indicator.classList.toggle('text', accent === 'text')
        indicator.classList.toggle('tmux', accent === 'tmux')
    }

    private getIndicator (): HTMLElement {
        if (!this.indicator) {
            this.indicator = document.createElement('div')
            this.indicator.className = 'tabby-gamepad-indicator'
            this.indicator.hidden = true
            document.body.appendChild(this.indicator)
        }
        return this.indicator
    }

    // --- actions ---
    // The overlays are plain DOM; only calls into Tabby need Angular's zone

    private runHotkey (hotkey: string): void {
        this.zone.run(() => {
            this.commands.runHotkey(hotkey).catch(err => console.error('[gamepad]', hotkey, err))
        })
    }

    private showNotice (text: string): void {
        this.notice = text
        this.updateIndicator()
        clearTimeout(this.noticeTimer)
        this.noticeTimer = setTimeout(() => {
            if (this.notice === text) {
                this.notice = null
                this.updateIndicator()
            }
        }, 4000)
    }

    /**
     * Takes the inline suggestion: End, then Right at the end of the line,
     * which is what accepts it in PSReadLine (ForwardChar), fish and
     * zsh-autosuggestions. Without a suggestion it just moves to the end.
     */
    private acceptSuggestion (): void {
        const buffer = this.focusedXterm()?.buffer.active as any
        const line = buffer?.getLine(buffer.baseY + buffer.cursorY)
        const after: string = line?.translateToString(true, buffer.cursorX) ?? ''
        if (!after.trim()) {
            this.showNotice('No suggestion to accept · keep typing, suggestions come from your history')
            return
        }
        this.typeIntoShell(KEY_END + KEY_RIGHT)
    }

    /** The PowerShell helper for wherever the focused pane's shell runs, or null outside a terminal */
    private async getCompleter (): Promise<PowerShellCompleter|null> {
        const target = await this.focusedTarget()
        // Connections that have closed take their helpers with them
        for (const [key, completer] of this.completers) {
            if (!completer.target.alive()) {
                completer.dispose()
                this.completers.delete(key)
            }
        }
        if (!target) {
            return null
        }
        // Here: the same PowerShell as the focused pane runs, when its profile names one
        const command: string|undefined = (this.focusedTerminal()?.profile as any)?.options?.command
        const executable = target.kind !== 'local' ? 'pwsh' : command && /pwsh(\.exe)?$/.test(command) ? command : 'pwsh'
        const key = `${target.key}\0${executable}`
        let completer = this.completers.get(key)
        if (!completer) {
            completer = new PowerShellCompleter(target, executable)
            this.completers.set(key, completer)
        }
        return completer
    }

    /** "Completing on aura…" when the pane is on another machine */
    private where (completer: PowerShellCompleter): string {
        return completer.target.host ? ` on ${completer.target.host}` : ''
    }

    private async openCompletions (): Promise<void> {
        const terminal = this.focusedTerminal()
        const prompt = readPromptLine((terminal?.frontend as any)?.xterm)
        if (!terminal || !prompt) {
            return
        }
        if (!prompt.input.trim()) {
            this.showNotice('Type a command first, then X for completions')
            return
        }

        const generation = ++this.menuGeneration
        let result: Awaited<ReturnType<PowerShellCompleter['complete']>>|null = null
        let host: string|null = null
        try {
            const completer = await this.getCompleter()
            if (!completer) {
                return
            }
            host = completer.target.host ?? null
            this.showNotice(`Completing${this.where(completer)}…`)
            result = await completer.complete(prompt.input, prompt.cwd)
        } catch (err) {
            this.showNotice(`Completion failed: ${err.message ?? err}`)
            return
        }
        if (generation !== this.menuGeneration || this.mode !== 'shell' || this.picker) {
            return
        }
        if (!result.matches.length) {
            this.showNotice(`No completions for "${prompt.input.trim()}"`)
            return
        }

        // Like Tab: erase the partial word the completion replaces, then type it
        const erase = '\x7f'.repeat(Math.max(0, prompt.input.length - result.index))
        // Files and folders picked here are remembered for the folder listed
        const folder = listedFolder(prompt.cwd, prompt.input.slice(result.index), host)
        const toNode = (match: CompletionMatch): MenuNode => ({
            label: match.label,
            getKeystrokes: () => {
                if (folder && isFileType(match.type) && !match.label.includes('..')) {
                    this.recentPicks.record(folder, match.label)
                }
                return erase + completionKeystrokes(match.text, match.type)
            },
        })
        const children = result.matches.filter(x => x.group !== 'common').map(toNode)
        // PowerShell never offers the parent folder. Add it when folders are on
        // offer and the word so far is only ../ steps (so ../ then X gives ../..)
        const ups = /^((?:\.\.[\\/])*)[^\\/]*$/.exec(prompt.input.slice(result.index))
        if (ups && result.matches.some(x => x.type === 'ProviderContainer')) {
            children.unshift(toNode({ text: ups[1] + '..', label: ups[1] + '..', type: 'ProviderContainer' }))
        }
        // Up to five recent picks on offer here, newest first, in a row of their own
        let pinned = 0
        if (folder) {
            const files = result.matches.filter(x => x.group !== 'common' && isFileType(x.type))
            const recent = this.recentPicks.get(folder)
                .map(label => files.find(x => x.label === label))
                .filter((x): x is CompletionMatch => !!x)
            children.unshift(...recent.map(toNode))
            pinned = recent.length
        }
        const common = result.matches.filter(x => x.group === 'common').map(toNode)
        if (common.length) {
            // Like Get-Command -Syntax: one entry standing for Verbose, ErrorAction, ...
            children.push({ label: '[<CommonParameters>]', children: common })
        }
        await this.openMenu([{
            label: 'Completions',
            title: `Completions · ${prompt.input.trim()}`,
            children,
            pinned,
        }])
    }

    private async openAliasMenu (): Promise<void> {
        const generation = ++this.menuGeneration
        let aliases: CompletionMatch[] = []
        let where = ''
        try {
            const completer = await this.getCompleter()
            if (!completer) {
                return
            }
            where = this.where(completer)
            this.showNotice(`Loading aliases${where}…`)
            aliases = await completer.aliases()
        } catch (err) {
            this.showNotice(`Could not list aliases: ${err.message ?? err}`)
            return
        }
        if (generation !== this.menuGeneration || this.mode !== 'shell' || this.picker) {
            return
        }
        await this.openMenu([{
            label: 'Aliases',
            title: `PowerShell aliases${where}`,
            children: aliases.map(x => ({ label: `${x.text} → ${x.label}`, insert: x.text })),
        }])
    }

    /** Functions grouped by where they come from: session/$PROFILE first, then each module */
    private async openFunctionMenu (): Promise<void> {
        const generation = ++this.menuGeneration
        let functions: CompletionMatch[] = []
        let where = ''
        try {
            const completer = await this.getCompleter()
            if (!completer) {
                return
            }
            where = this.where(completer)
            this.showNotice(`Loading functions${where}…`)
            functions = await completer.functions()
        } catch (err) {
            this.showNotice(`Could not list functions: ${err.message ?? err}`)
            return
        }
        if (generation !== this.menuGeneration || this.mode !== 'shell' || this.picker) {
            return
        }
        const bySource = new Map<string, MenuNode[]>()
        for (const f of functions) {
            const source = f.label || 'Session & $PROFILE'
            bySource.set(source, [...bySource.get(source) ?? [], { label: f.text, insert: f.text }])
        }
        const sources = [...bySource.keys()].sort((a, b) =>
            Number(b === 'Session & $PROFILE') - Number(a === 'Session & $PROFILE') || a.localeCompare(b))
        await this.openMenu([{
            label: 'Functions',
            title: `Functions${where} · session, $PROFILE, modules`,
            children: sources.map(source => ({
                label: `${source} (${bySource.get(source)!.length})`,
                title: `Functions · ${source}`,
                children: bySource.get(source)!,
            })),
        }])
    }

    private focusedTerminal (): BaseTerminalTabComponent<any>|null {
        let tab = this.app.activeTab
        if (tab instanceof SplitTabComponent) {
            tab = tab.getFocusedTab()
        }
        return tab instanceof BaseTerminalTabComponent ? tab : null
    }

    private focusedXterm (): XtermSelection|null {
        return (this.focusedTerminal()?.frontend as any)?.xterm ?? null
    }

    /**
     * Dictated text as a paste: wrapped in bracketed paste markers when the
     * program in the pane asked for them (Neovim always does; tmux passes
     * them through), so it arrives as one paste, not as keys to execute
     */
    private pasteIntoPane (text: string): void {
        const terminal = this.focusedTerminal()
        if (!terminal) {
            return
        }
        const data = terminal.frontend?.supportsBracketedPaste() ? `\x1b[200~${text}\x1b[201~` : text
        this.zone.run(() => terminal.sendInput(data))
    }

    private typeIntoShell (text: string): void {
        const terminal = this.focusedTerminal()
        if (terminal) {
            this.zone.run(() => terminal.sendInput(text))
        }
    }

    /** Where the focused pane's shell runs: here, a Tabby SSH profile's host, or the host of an `ssh` typed into it */
    private async focusedTarget (): Promise<ShellTarget|null> {
        const session: any = this.focusedTerminal()?.session
        const ssh: SSHLike|null = typeof session?.ssh?.openExecChannel === 'function' ? session.ssh : null
        return resolveTarget(ssh ? null : await this.focusedShellPID(), ssh, session?.ssh?.profile?.options?.host ?? null)
    }

    /** PID of the shell in the focused pane, for reading its environment */
    private async focusedShellPID (): Promise<number|null> {
        // ponytail: the local session keeps its PTY private; reach in rather than patch tabby-local
        const pty = (this.focusedTerminal()?.session as any)?.pty
        try {
            return await pty?.getPID() ?? null
        } catch {
            return null
        }
    }
}
