/**
 * Controller → remote Neovim, over the pane's own SSH connection.
 *
 * Each Tabby SSH session gets a remote forward on 127.0.0.1:<port> (default
 * 47800) whose connections are served right here. A program on the remote
 * (seeker.nvim) connects to it and reads the controller as a stream of Linux
 * joystick records, the same 8 bytes /dev/input/js* gives:
 *
 *   u32 time_ms | i16 value | u8 type | u8 number      (little endian)
 *
 * type 1 = button, 2 = axis, numbered as the xpad driver does (Xbox layout),
 * so a reader of the real device decodes this unchanged.
 *
 * Start goes to every connection whenever Tabby acts on it (window focused),
 * whatever pane is focused: Tabby flips pass through on it, and the reader
 * flips in step, just as a Neovim reading the device here sees every press.
 * Everything else flows only while pass through is on and the focused pane is
 * an SSH tab to that connection's host; when that ends, whatever is still held
 * is sent as released so nothing on the remote keeps repeating.
 */

/** W3C standard-mapping button → xpad js button */
const BUTTONS: [w3c: number, js: number][] = [
    [0, 0], [1, 1], [2, 2], [3, 3], // A B X Y
    [4, 4], [5, 5], // LB RB
    [8, 6], [9, 7], // View Start
    [16, 8], // Guide
    [10, 9], [11, 10], // LS RS
]
/** W3C axis → js axis (lx ly rx ry) */
const AXES: [w3c: number, js: number][] = [[0, 0], [1, 1], [2, 3], [3, 4]]
/** W3C analog trigger buttons → js axis (LT RT) */
const TRIGGERS: [w3c: number, js: number][] = [[6, 2], [7, 5]]
const JS_HAT_X = 6
const JS_HAT_Y = 7

const TYPE_BUTTON = 0x01
const TYPE_AXIS = 0x02
/** Start, as encodeState keys it */
export const START_KEY = `${TYPE_BUTTON}:7`

const AXIS_MAX = 32767
/** Axis values are rounded to this step so stick noise doesn't stream constantly */
const AXIS_STEP = 256

/** Retry a failed forward request (port busy, not authenticated yet) this often */
const RETRY_MS = 10000

export interface PadState {
    buttons: readonly { pressed: boolean, value: number }[]
    axes: readonly number[]
}

/** The key is `type:number`; values as they would be sent */
export function encodeState (pad: PadState): Map<string, number> {
    const out = new Map<string, number>()
    const pressed = (i: number) => pad.buttons[i]?.pressed ?? false
    for (const [w3c, js] of BUTTONS) {
        if (w3c < pad.buttons.length) {
            out.set(`${TYPE_BUTTON}:${js}`, pressed(w3c) ? 1 : 0)
        }
    }
    const quantize = (v: number) => Math.max(-AXIS_MAX, Math.min(AXIS_MAX, Math.round(v * AXIS_MAX / AXIS_STEP) * AXIS_STEP))
    for (const [w3c, js] of AXES) {
        out.set(`${TYPE_AXIS}:${js}`, quantize(pad.axes[w3c] ?? 0))
    }
    // Triggers rest at -32767 and read 32767 fully pulled, as on the real device
    for (const [w3c, js] of TRIGGERS) {
        out.set(`${TYPE_AXIS}:${js}`, quantize((pad.buttons[w3c]?.value ?? 0) * 2 - 1))
    }
    const hat = (neg: number, pos: number) => pressed(neg) ? -AXIS_MAX : pressed(pos) ? AXIS_MAX : 0
    out.set(`${TYPE_AXIS}:${JS_HAT_X}`, hat(14, 15))
    out.set(`${TYPE_AXIS}:${JS_HAT_Y}`, hat(12, 13))
    return out
}

export function record (time: number, type: number, number: number, value: number): Buffer {
    const b = Buffer.alloc(8)
    b.writeUInt32LE(Math.floor(time) >>> 0, 0)
    b.writeInt16LE(value, 4)
    b.writeUInt8(type, 6)
    b.writeUInt8(number, 7)
    return b
}

/** Nothing pressed, sticks centred, triggers released */
export const REST = encodeState({ buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })), axes: [0, 0, 0, 0] })

/** Records for what changed between two encoded states (Start excluded) */
export function diffRecords (time: number, before: Map<string, number>, after: Map<string, number>): Buffer[] {
    const out: Buffer[] = []
    for (const [key, value] of after) {
        if (key === START_KEY || before.get(key) === value) {
            continue
        }
        const [type, number] = key.split(':').map(x => parseInt(x))
        // A button is reported before axes, as the kernel does: ordering doesn't matter to readers
        out.push(record(time, type, number, value))
    }
    return out
}

/** tabby-ssh SSHSession, the parts used here */
export interface ForwardingSSH {
    open: boolean
    profile?: { options?: { host?: string, user?: string, port?: number } }
    addRemoteForwardHandler: (host: string, port: number, handler: (channel: ForwardChannel) => void) => Promise<number>
    willDestroy$: { subscribe: (fn: () => void) => unknown }
}

export interface ForwardChannel {
    write: (data: Uint8Array) => Promise<void>
    close: () => Promise<void>
    closed$: { subscribe: (fn: () => void) => unknown }
    eof$: { subscribe: (fn: () => void) => unknown }
}

/**
 * Two tabs to the same host share one remote port: the first to bind it gets
 * every connection. So a connection belongs to any focused session on that host.
 */
function sameHost (a: ForwardingSSH, b: ForwardingSSH): boolean {
    if (a === b) {
        return true
    }
    const key = (s: ForwardingSSH) => {
        const o = s.profile?.options
        return o?.host ? `${o.user ?? ''}@${o.host}:${o.port ?? 22}` : null
    }
    const ka = key(a)
    return ka !== null && ka === key(b)
}

class Connection {
    /** Controller state as the reader last heard it */
    seen = new Map(REST)
    /** Buttons and axes (beyond Start) are flowing to it */
    streaming = false
    private pending: Buffer[] = []
    private writing = false
    closed = false

    constructor (public readonly session: ForwardingSSH, private channel: ForwardChannel, private onError: (e: unknown) => void) {
        channel.closed$.subscribe(() => { this.closed = true })
        // The reader hung up its side; nothing more we send would be read
        channel.eof$.subscribe(() => this.close())
    }

    send (records: Buffer[]): void {
        if (this.closed || !records.length) {
            return
        }
        this.pending.push(...records)
        this.flush()
    }

    close (): void {
        if (!this.closed) {
            this.closed = true
            this.channel.close().catch(() => null)
        }
    }

    /** One write in flight at a time; records queued meanwhile go out together */
    private flush (): void {
        if (this.writing || this.closed || !this.pending.length) {
            return
        }
        const data = Buffer.concat(this.pending)
        this.pending = []
        this.writing = true
        this.channel.write(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)).then(() => {
            this.writing = false
            this.flush()
        }, e => {
            this.writing = false
            this.onError(e)
            this.close()
        })
    }
}

export class SSHGamepadForwarder {
    /** Forward state per SSH session: the bound port, or when to try again */
    private forwards = new WeakMap<ForwardingSSH, { port: number|null, retryAt: number, requesting: boolean }>()
    private connections: Connection[] = []

    constructor (
        private port: () => number,
        private log: (message: string, error?: unknown) => void,
    ) { }

    /** True for the sessions Tabby's SSH plugin creates (older builds lack the hook) */
    static supports (ssh: unknown): ssh is ForwardingSSH {
        return typeof (ssh as Partial<ForwardingSSH>|null)?.addRemoteForwardHandler === 'function'
    }

    /**
     * Call every frame. `focused` is the focused pane's SSH session (null when
     * the pane isn't SSH). `windowFocused`: Tabby is acting on the controller
     * (it ignores it otherwise). `passThrough`: Tabby's pass through mode.
     */
    update (now: number, pad: PadState|null, focused: ForwardingSSH|null, windowFocused: boolean, passThrough: boolean): void {
        if (focused?.open) {
            this.ensureForward(focused, now)
        }
        this.connections = this.connections.filter(c => !c.closed)

        const state = pad ? encodeState(pad) : REST
        const start = state.get(START_KEY) ?? 0
        for (const c of this.connections) {
            // Start presses Tabby doesn't see (window unfocused) aren't sent either,
            // but are noted so letting go later isn't taken for a press
            if (start !== c.seen.get(START_KEY)) {
                c.seen.set(START_KEY, start)
                if (windowFocused) {
                    c.send([record(now, TYPE_BUTTON, 7, start)])
                }
            }

            const streaming = windowFocused && passThrough && focused !== null && sameHost(c.session, focused)
            if (streaming && !c.streaming) {
                // Whatever is already held when it starts isn't a fresh press
                c.seen = new Map(state)
            } else if (streaming) {
                c.send(diffRecords(now, c.seen, state))
                c.seen = new Map(state)
            } else if (c.streaming) {
                c.send(diffRecords(now, c.seen, REST))
                c.seen = new Map(REST)
                c.seen.set(START_KEY, start)
            }
            c.streaming = streaming
        }
    }

    private ensureForward (ssh: ForwardingSSH, now: number): void {
        let fw = this.forwards.get(ssh)
        if (!fw) {
            fw = { port: null, retryAt: 0, requesting: false }
            this.forwards.set(ssh, fw)
            ssh.willDestroy$.subscribe(() => {
                for (const c of this.connections.filter(x => x.session === ssh)) {
                    c.closed = true
                }
            })
        }
        if (fw.port !== null || fw.requesting || now < fw.retryAt) {
            return
        }
        const state = fw
        state.requesting = true
        const port = this.port()
        ssh.addRemoteForwardHandler('127.0.0.1', port, channel => {
            this.connections.push(new Connection(ssh, channel, e => this.log('Gamepad forward: write failed', e)))
        }).then(bound => {
            state.port = bound
            this.log(`Gamepad forward: remote 127.0.0.1:${bound} → controller`)
        }, e => {
            // Usually another Tabby session to the same host has the port; its
            // connections still count for this pane (see sameHost)
            state.retryAt = performance.now() + RETRY_MS
            this.log(`Gamepad forward: remote refused 127.0.0.1:${port}`, e)
        }).finally(() => {
            state.requesting = false
        })
    }
}
