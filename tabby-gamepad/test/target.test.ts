import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseSshArgs } from '../src/target'

test('plain destination', () => {
    assert.deepEqual(parseSshArgs(['aura']), { options: [], destination: 'aura', command: [], noShell: false })
})

test('keeps identity, port, jump and -o options; drops tty and verbose flags', () => {
    const parsed = parseSshArgs(['-tv', '-A', '-p2222', '-i', '/k/id', '-J', 'bastion', '-oUser=me', 'me@host', 'tmux', 'attach'])
    assert.deepEqual(parsed, {
        options: ['-A', '-p', '2222', '-i', '/k/id', '-J', 'bastion', '-o', 'User=me'],
        destination: 'me@host',
        command: ['tmux', 'attach'],
        noShell: false,
    })
})

test('drops forwards and control options so the side connection cannot clash', () => {
    const parsed = parseSshArgs(['-L', '8080:localhost:80', '-R9000:x:9', '-D', '1080', '-M', '-S', '/tmp/cm', '-E', '/tmp/log', 'host'])
    assert.deepEqual(parsed!.options, ['-S', '/tmp/cm'])
    assert.equal(parsed!.destination, 'host')
})

test('-W and -N have no shell behind them', () => {
    assert.equal(parseSshArgs(['-W', '%h:%p', 'jump'])?.noShell, true)
    assert.equal(parseSshArgs(['-NL', '1:a:2', 'host'])?.noShell, true)
})

test('-- ends options; no destination is null', () => {
    assert.equal(parseSshArgs(['-p', '22', '--', '-odd-host'])?.destination, '-odd-host')
    assert.equal(parseSshArgs(['-p', '22']), null)
})
