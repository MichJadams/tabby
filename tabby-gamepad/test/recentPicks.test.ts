import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { gridMove } from '../src/gridMenu'
import { RecentPicks, isFileType, listedFolder } from '../src/recentPicks'

test('the folder a completion lists', () => {
    assert.equal(listedFolder('/home/me', ''), '/home/me')
    assert.equal(listedFolder('/home/me', 'Pro'), '/home/me')
    assert.equal(listedFolder('/home/me/', 'Projects/se'), '/home/me/Projects')
    assert.equal(listedFolder('/home/me', './Projects/'), '/home/me/Projects')
    assert.equal(listedFolder('/home/me/Projects', '../'), '/home/me')
    assert.equal(listedFolder('/home/me', '~/Projects/x'), '~/Projects')
    assert.equal(listedFolder('/home/me', '/etc/ss'), '/etc')
    assert.equal(listedFolder('/home/me', "'My Files/a"), '/home/me/My Files')
    assert.equal(listedFolder('C:\\Users\\me', 'Docs\\x'), 'C:/Users/me/Docs')
    assert.equal(listedFolder('/home/me', 'Pro', 'aura'), 'aura:/home/me')
    assert.equal(listedFolder(null, 'Pro'), null, 'relative with no known location')
    assert.equal(listedFolder(null, '/etc/x'), '/etc', 'absolute needs no location')
})

test('file types', () => {
    assert.ok(isFileType('ProviderContainer') && isFileType('ProviderItem'))
    assert.ok(!isFileType('ParameterName') && !isFileType('Command'))
})

test('recent picks: newest first, five per folder, kept across instances', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-recent-')), 'sub', 'recent.json')
    const picks = new RecentPicks(file)
    assert.deepEqual(picks.get('/home/me'), [])
    for (const name of ['a', 'b', 'c', 'Projects', 'd', 'e']) {
        picks.record('/home/me', name)
    }
    assert.deepEqual(picks.get('/home/me'), ['e', 'd', 'Projects', 'c', 'b'])
    picks.record('/home/me', 'Projects')
    assert.deepEqual(picks.get('/home/me'), ['Projects', 'e', 'd', 'c', 'b'], 'picking again moves it to the front, no duplicate')
    picks.record('/tmp', 'x')
    assert.deepEqual(picks.get('/tmp'), ['x'], 'per folder')
    assert.deepEqual(new RecentPicks(file).get('/home/me'), ['Projects', 'e', 'd', 'c', 'b'], 'saved to disk')
})

test('recent picks: a broken file reads as empty', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-recent-')), 'recent.json')
    fs.writeFileSync(file, '{not json')
    assert.deepEqual(new RecentPicks(file).get('/x'), [])
})

test('grid moves without a pinned section (as before)', () => {
    // 7 items, 3 columns: rows [0 1 2] [3 4 5] [6]
    assert.equal(gridMove(0, 'left', 7, 3), 0)
    assert.equal(gridMove(6, 'right', 7, 3), 6)
    assert.equal(gridMove(1, 'down', 7, 3), 4)
    assert.equal(gridMove(5, 'down', 7, 3), 6, 'partial last row: its last item')
    assert.equal(gridMove(6, 'down', 7, 3), 6)
    assert.equal(gridMove(1, 'up', 7, 3), 1)
    assert.equal(gridMove(6, 'up', 7, 3), 3)
})

test('grid moves with a pinned "Recent" row', () => {
    // 2 pinned + 7, 3 columns: rows [0 1] | [2 3 4] [5 6 7] [8]
    assert.equal(gridMove(0, 'down', 9, 3, 2), 2, 'Recent → first row below, same column')
    assert.equal(gridMove(1, 'down', 9, 3, 2), 3)
    assert.equal(gridMove(4, 'up', 9, 3, 2), 1, 'up into the shorter Recent row: its last item')
    assert.equal(gridMove(2, 'up', 9, 3, 2), 0)
    assert.equal(gridMove(0, 'up', 9, 3, 2), 0)
    assert.equal(gridMove(1, 'right', 9, 3, 2), 2, 'right runs on into the rest')
    assert.equal(gridMove(7, 'down', 9, 3, 2), 8)
    // 5 pinned, 1 column (list view): plain up / down
    assert.equal(gridMove(4, 'down', 8, 1, 5), 5)
    assert.equal(gridMove(5, 'up', 8, 1, 5), 4)
})
