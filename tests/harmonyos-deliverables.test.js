'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Deliverables.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

test('HarmonyOS folds only valid Host delivery records and keeps original file positions across replay', async () => {
  const { deliveryNotice, distinctDeliveries } = await load()
  assert.equal(deliveryNotice('tool/result', 1, 0, 'call', [{ path: 'report.md' }]), undefined)
  assert.equal(deliveryNotice('deliverables/presented', 1, 0, '', [{ path: 'report.md' }]), undefined)
  assert.equal(deliveryNotice('deliverables/presented', -1, 0, 'call', [{ path: 'report.md' }]), undefined)
  const first = deliveryNotice('deliverables/presented', 4, 0, 'call', [
    null, { path: 'report.md', description: ' Draft explanation ' }, { path: 'https://example.net/report' }, { path: 'out.png' },
  ])
  assert.equal(first.turn, 0)
  assert.deepEqual(first.files.map(file => [file.index, file.name, file.description]),
    [[1, 'report.md', 'Draft explanation'], [3, 'out.png', '']])
  const replay = deliveryNotice('deliverables/presented', 10, 0, 'call', [{ path: 'out.png' }])
  const second = deliveryNotice('deliverables/presented', 12, 1, 'new', [{ path: 'out.png' }])
  assert.deepEqual(distinctDeliveries([second, replay, first]).map(notice => [notice.seq, notice.files.length]), [[4, 2], [12, 1]])
})

test('HarmonyOS resolves Host paths without using the gateway default root for a relative delivery', async () => {
  const { deliveryTarget } = await load()
  assert.deepEqual(deliveryTarget('reports/summary.md', '/repo/work'), { path: '/repo/work/reports/summary.md', name: 'summary.md' })
  assert.deepEqual(deliveryTarget('report.md', 'D:\\host\\project'), { path: 'D:\\host\\project\\report.md', name: 'report.md' })
  assert.deepEqual(deliveryTarget('../safe/report.md', '/repo/sub'), { path: '/repo/sub/../safe/report.md', name: 'report.md' })
  assert.deepEqual(deliveryTarget('\\\\corp.internal\\shared\\result.png', ''), {
    path: '\\\\corp.internal\\shared\\result.png', name: 'result.png',
  })
  assert.deepEqual(deliveryTarget('~/file.txt', ''), { path: '~/file.txt', name: 'file.txt' })
  for (const path of ['file:///tmp/doc.md', 'https://example.net/doc.md', '\\\\?\\D:\\temp\\file.txt',
    '\\\\.\\dev\\file.txt', 'C:file.txt', '/host/file.txt ', '\\single\\relative', './..', 'bad\x00name']) {
    assert.equal(deliveryTarget(path, '/working'), undefined, path)
  }
  assert.equal(deliveryTarget('report.md', ''), undefined)
  assert.equal(deliveryTarget('report.md:stream', 'D:\\host'), undefined)
})

test('HarmonyOS resolves relative deliverables against the known directory at delivery time', async () => {
  const { deliveryDirectory, deliveryTarget } = await load()
  const history = [{ seq: 30, path: '/new' }, { seq: 10, path: '/old' }, { seq: 16, path: '/middle' }]
  assert.equal(deliveryDirectory(24, '/current', history), '/middle')
  assert.equal(deliveryDirectory(9, '/wrong-current-root', history), '')
  assert.equal(deliveryDirectory(30, '/current', history), '/new')
  assert.equal(deliveryDirectory(9, '/current', []), '/current')
  assert.equal(deliveryTarget('report.md', deliveryDirectory(9, '/current', history)), undefined)
})
