import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SSHGamepadForwarder, diffRecords, encodeState, record } from '../src/sshForward'

type Btn = { pressed: boolean, value: number }
const released = (): Btn => ({ pressed: false, value: 0 })
function pad (overrides: Record<number, number> = {}, axes: number[] = [0, 0, 0, 0]) {
    const buttons: Btn[] = Array.from({ length: 17 }, released)
    for (const [i, v] of Object.entries(overrides)) {
        buttons[Number(i)] = { pressed: v >= 0.5, value: v }
    }
    return { buttons, axes }
}

/** [type, number, value] for each 8-byte record */
function decode (data: Uint8Array): [number, number, number][] {
    const b = Buffer.from(data)
    const out: [number, number, number][] = []
    for (let i = 0; i + 8 <= b.length; i += 8) {
        out.push([b.readUInt8(i + 6), b.readUInt8(i + 7), b.readInt16LE(i + 4)])
    }
    return out
}

test('record layout matches the Linux js_event struct', () => {
    const r = record(0x01020304, 2, 7, -32767)
    assert.deepEqual([...r], [0x04, 0x03, 0x02, 0x01, 0x01, 0x80, 2, 7])
})

test('maps the W3C standard layout onto xpad numbering', () => {
    const s = encodeState(pad({ 0: 1, 8: 1, 9: 1, 13: 1, 7: 1 }, [0, 0, 1, 0]))
    assert.equal(s.get('1:0'), 1) // A
    assert.equal(s.get('1:6'), 1) // View → js 6
    assert.equal(s.get('1:7'), 1) // Start → js 7
    assert.equal(s.get('2:7'), 32767) // D-pad down → hat y +
    assert.equal(s.get('2:6'), 0)
    assert.equal(s.get('2:5'), 32767) // RT fully pulled
    assert.equal(s.get('2:2'), -32767) // LT at rest
    assert.equal(s.get('2:3'), 32767) // right stick x → js axis 3
})

test('diff only reports changes, and leaves Start out', () => {
    const a = encodeState(pad())
    const b = encodeState(pad({ 1: 1, 9: 1 }))
    assert.deepEqual(diffRecords(0, a, b).map(r => decode(r)[0]), [[1, 1, 1]])
    assert.deepEqual(diffRecords(0, b, b), [])
})

function fakeSession (host = 'h') {
    const handlers: ((ch: any) => void)[] = []
    const destroy: (() => void)[] = []
    return {
        open: true,
        profile: { options: { host, user: 'u', port: 22 } },
        handlers,
        requested: 0,
        async addRemoteForwardHandler (_host: string, port: number, h: (ch: any) => void) {
            this.requested++
            handlers.push(h)
            return port
        },
        willDestroy$: { subscribe: (fn: () => void) => destroy.push(fn) },
    }
}

function fakeChannel () {
    const written: [number, number, number][] = []
    const closed: (() => void)[] = []
    return {
        written,
        write: async (d: Uint8Array) => { written.push(...decode(d)) },
        close: async () => closed.forEach(f => f()),
        closed$: { subscribe: (fn: () => void) => closed.push(fn) },
        eof$: { subscribe: () => null },
    }
}

const tick = () => new Promise(r => setImmediate(r))

test('Start goes everywhere; the rest only in pass through to the focused host', async () => {
    const fwd = new SSHGamepadForwarder(() => 47800, () => null)
    const ssh = fakeSession('ec2')
    fwd.update(0, pad(), ssh, true, false)
    await tick()
    assert.equal(ssh.requested, 1)
    fwd.update(1, pad(), ssh, true, false)
    assert.equal(ssh.requested, 1, 'forward requested once per session')

    const ch = fakeChannel()
    ssh.handlers[0](ch)
    fwd.update(2, pad({ 0: 1 }), ssh, true, false)
    await tick()
    assert.deepEqual(ch.written, [], 'A outside pass through is not sent')

    // Start: Tabby turns pass through on in the same frame
    fwd.update(3, pad({ 0: 1, 9: 1 }), ssh, true, true)
    await tick()
    assert.deepEqual(ch.written, [[1, 7, 1]], 'Start sent; A held across it is not a fresh press')

    fwd.update(4, pad({ 12: 1 }), ssh, true, true)
    await tick()
    assert.deepEqual(ch.written.slice(1), [[1, 7, 0], [1, 0, 0], [2, 7, -32767]], 'stream while in pass through (Start first)')

    fwd.update(5, pad({ 12: 1 }), null, true, true) // focus moved to a local pane, D-pad still held
    await tick()
    assert.deepEqual(ch.written.slice(4), [[2, 7, 0]], 'held D-pad released when streaming stops')

    fwd.update(6, pad({ 9: 1 }), null, true, false) // Start from the local pane: pass through off
    await tick()
    assert.deepEqual(ch.written.slice(5), [[1, 7, 1]], 'Start reaches the remote even from another pane')

    fwd.update(7, pad(), ssh, false, false)
    fwd.update(8, pad({ 9: 1 }), ssh, false, false) // window unfocused: Tabby ignores it
    fwd.update(9, pad({ 9: 1 }), ssh, true, false)
    fwd.update(10, pad(), ssh, true, false)
    await tick()
    assert.deepEqual(ch.written.slice(6), [[1, 7, 0]], 'unseen Start press not sent; release is harmless')
})

test('a connection on another tab to the same host follows that tab', async () => {
    const fwd = new SSHGamepadForwarder(() => 47800, () => null)
    const first = fakeSession('ec2')
    const second = fakeSession('ec2')
    const other = fakeSession('elsewhere')
    fwd.update(0, pad(), first, true, false)
    await tick()
    const ch = fakeChannel()
    first.handlers[0](ch)
    fwd.update(1, pad(), second, true, true)
    fwd.update(2, pad({ 0: 1 }), second, true, true)
    await tick()
    assert.deepEqual(ch.written, [[1, 0, 1]])
    fwd.update(3, pad({ 0: 1 }), other, true, true)
    await tick()
    assert.deepEqual(ch.written.slice(1), [[1, 0, 0]])
})
