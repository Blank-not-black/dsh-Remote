'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/PendingNoticeTarget.ets')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))

test('HarmonyOS notification taps expire and are scoped to the exact active Host, session and request', async () => {
  const { parsePendingNotice, requestForPendingNotice } = await load()
  const approval = { sessionId: 's', key: 'approval:a', rpcId: 'r' }
  const target = { ...approval, hostId: 'host-a', expiresAt: 12000 }
  assert.deepEqual(parsePendingNotice(JSON.stringify(target), 11000), target)
  assert.equal(parsePendingNotice(JSON.stringify(target), 12000), undefined)
  assert.equal(parsePendingNotice(JSON.stringify({ ...target, key: 'question:different' }), 11000), undefined)
  assert.equal(parsePendingNotice(JSON.stringify({ ...target, expiresAt: Number.MAX_SAFE_INTEGER }), 11000), undefined)
  assert.equal(requestForPendingNotice(target, 'host-b', [approval]), undefined)
  assert.equal(requestForPendingNotice(target, 'host-a', [{ ...approval, sessionId: 'different' }]), undefined)
  assert.equal(requestForPendingNotice(target, 'host-a', [{ ...approval, rpcId: 'replacement' }]), undefined)
  assert.equal(requestForPendingNotice(target, 'host-a', [approval]), approval)
})

test('HarmonyOS only notifies for new live requests that remain pending after processing the batch', async () => {
  const { newPendingNotices } = await load()
  const old = { sessionId: 's', key: 'approval:a', rpcId: 'old' }
  const current = { ...old, rpcId: 'new' }
  const question = { sessionId: 't', key: 'question:q', rpcId: 'q' }
  assert.deepEqual(newPendingNotices([old], [old, question], [old, question]), [question])
  assert.deepEqual(newPendingNotices([], [question], []), [])
  assert.deepEqual(newPendingNotices([], [], [question]), [])
  assert.deepEqual(newPendingNotices([old], [current], [current]), [current])
})
