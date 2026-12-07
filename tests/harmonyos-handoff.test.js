'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Handoff.ets'), 'utf8')
const page = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/pages/Index.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
const now = Date.UTC(2031, 2, 14)
const week = 7 * 24 * 3600000

test('HarmonyOS accepts only fresh, well-formed pointers written by another device', async () => {
  const { readHandoff } = await load()
  const pointer = { sessionId: 'test:remote', clientId: 'remote-1', at: now - week, title: ' next\nline ', device: 'Mate' }
  assert.deepEqual(readHandoff(pointer, 'local-1', now), { ...pointer, title: 'next line' })
  for (const candidate of [null, [], {}, { ...pointer, at: now - week - 1 }, { ...pointer, at: now + 3600000 },
    { ...pointer, sessionId: 'test\x00id' }, { ...pointer, sessionId: 'z'.repeat(129) },
    { ...pointer, clientId: '' }, { ...pointer, clientId: 'local-1' }]) {
    assert.equal(readHandoff(candidate, 'local-1', now), undefined)
  }
  assert.equal(readHandoff(pointer, '', now), undefined)
  assert.deepEqual(readHandoff({ ...pointer, title: {}, device: 12 }, 'local-1', now), { ...pointer, title: '', device: '' })
})

test('HarmonyOS publishes only real active sessions and excludes draft or history content', async () => {
  const { handoffPublication, handoffEligible } = await load()
  const write = (session, archived = false, activity = false) =>
    handoffPublication(session, archived, activity, ' Sample title ', 'Mate 90', 'same-device', now)
  assert.deepEqual(write({ sessionId: 'known', blank: false, draft: 'not sent', messages: ['not sent'] }),
    { sessionId: 'known', title: 'Sample title', device: 'Mate 90', clientId: 'same-device', at: now })
  assert.equal(write({ sessionId: 'blank', blank: true }), undefined)
  assert.equal(write({ sessionId: 'old-blank' }), undefined)
  assert.ok(write({ sessionId: 'old-active' }, false, true))
  assert.ok(write({ sessionId: 'historical-list-blank', blank: true }, false, true))
  assert.ok(write({ sessionId: 'running-empty', blank: true, running: true }))
  assert.equal(write({ sessionId: 'archived', blank: false }, true), undefined)
  for (const session of [{ origin: 'subagent' }, { readOnly: true }, { formatStatus: 'migration-required' }]) {
    assert.equal(write({ ...session, sessionId: 'excluded', blank: false }), undefined)
    assert.equal(handoffEligible({ ...session, sessionId: 'excluded' }, false), false)
  }
})

test('HarmonyOS dismissal identity covers the original publication only', async () => {
  const { handoffKey } = await load()
  const first = { sessionId: 'session:1', clientId: 'remote', at: now, title: 'Title', device: 'PC' }
  assert.equal(handoffKey(first), handoffKey({ ...first, title: 'Corrected label' }))
  for (const newer of [{ ...first, at: now + 1 }, { ...first, clientId: 'other' }, { ...first, sessionId: 'session:2' }]) {
    assert.notEqual(handoffKey(first), handoffKey(newer))
  }
})

test('the session home no longer renders the handoff card while read/publish stays wired', () => {
  // 组件文件保留（另一个入口将来可复用），但首页不再挂载它。
  assert.doesNotMatch(page, /from '\.\.\/components\/HandoffCard'/, 'HandoffCard import is gone from the page')
  assert.doesNotMatch(page, /\bHandoffCard\s*\(/, 'no HandoffCard instance on the home page')
  assert.doesNotMatch(page, /\.id\('handoff_card'\)/)
  assert.doesNotMatch(page, /\.id\('open_handoff'\)/)
  assert.doesNotMatch(page, /\.id\('handoff_notice'\)/)
  // 指针仍由网关保存：读取/发布逻辑与状态保留，/handoff 契约不变。
  assert.match(page, /private handoff\?: HandoffPointer/)
  assert.match(page, /private async refreshHandoff\(/)
  assert.match(page, /private publishActiveHandoff\(/)
  assert.match(page, /gateway\.handoff\(clientId\)/)
  assert.match(page, /gateway\.publishHandoff\(pointer\)/)
})
