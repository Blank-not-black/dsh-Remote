'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const forms = require('../public/announcement-forms.js')
const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')

const source = fs.readFileSync(path.join(__dirname, '../harmonyos-next/entry/src/main/ets/services/Community.ets'), 'utf8')
const { readAnnouncements, pollAvailable, makeVote, feedbackOutcome, mergeAnnouncementHistory, voteKey } = Function(
  'return ' + stripTypeScriptTypes(`(function () {
    ${source.replace(/\bexport /g, '')}
    return { readAnnouncements, pollAvailable, makeVote, feedbackOutcome, mergeAnnouncementHistory, voteKey };
  })()`))()

const legacy = { id: 'legacy', title: '旧投票', content: '正文',
  poll: { id: 'roadmap', question: '方向', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }
const form = { id: 'form', title: '新版问卷', body: '说明', summary: '摘要',
  sections: [{ title: '详情', content: '章节正文', expanded: true }],
  poll: { id: 'survey', question: '申请试用', questions: [
    { id: 'name', type: 'text', question: '称呼', maxLength: 20 },
    { id: 'needs', type: 'multiple', question: '希望使用', minSelections: 1, maxSelections: 2, options: [
      { id: 'files', label: '文件' }, { id: 'chats', label: '会话' }, { id: 'notify', label: '通知' },
    ] },
    { id: 'os', type: 'single', question: '设备', required: false, options: [
      { id: 'tablet', label: '平板' }, { id: 'phone', label: '手机' },
    ] },
  ] } }
const answer = [{ questionId: 'name', text: ' 测试者 ' }, { questionId: 'needs', optionIds: ['chats', 'files'] }]
const parsed = wire => readAnnouncements(wire)[0]

test('HarmonyOS announcement feed honors publication, version and expiry and keeps history read-only', () => {
  const now = Date.parse('2026-12-04T05:00:00Z')
  const visible = { ...legacy, id: 'new', publishedAt: now - 100, minVersion: '0.6.27-rc.2', maxVersion: '0.6.27-rc.11' }
  const expired = { ...legacy, id: 'expired', expiresAt: now - 1 }
  const board = readAnnouncements({ items: [legacy, visible, expired, { ...legacy, id: 'future', startsAt: now + 1 }] },
    now, '0.6.27-rc.10')
  assert.deepEqual(board.map(item => item.id), ['new', 'legacy'])
  assert.equal(readAnnouncements(visible, now, '0.6.27').length, 0)
  assert.equal(readAnnouncements(visible, now, '0.6.27-rc.1').length, 0)
  const past = readAnnouncements([expired], now, '', true)[0]
  assert.equal(pollAvailable(past, true, now), false)
  assert.equal(pollAvailable(board[0], false, now), false)
  assert.ok(pollAvailable(board[0], true, now))
  assert.deepEqual(mergeAnnouncementHistory([past], board).map(item => item.id), ['new', 'expired', 'legacy'])
  assert.equal(parsed(form).sections[0].content, '章节正文')
})

test('HarmonyOS sends both generations of poll in the exact format accepted by the gateway', () => {
  const vote = makeVote(parsed(legacy), [{ questionId: 'answer', optionIds: ['a'] }], '0.6.27')
  assert.equal(vote.optionId, 'a')
  assert.equal(vote.message, forms.encode(legacy.id, legacy.poll.id, { optionId: 'a' }))
  assert.equal(vote.answers, undefined)
  const choice = makeVote(parsed(form), answer, '0.6.27')
  const canonical = forms.validate(forms.normalize(form.poll, form.id), { answers: answer })
  assert.deepEqual(choice.answers, canonical.answers)
  assert.equal(choice.message, forms.encode(form.id, form.poll.id, canonical))
  const copied = readAnnouncements(JSON.parse(JSON.stringify([parsed(form)])), Date.now(), '', true)[0]
  assert.deepEqual(copied.poll, parsed(form).poll)
  assert.notEqual(voteKey('a:b', 'c'), voteKey('a', 'b:c'))
})

test('HarmonyOS rejects closed, malformed, oversized and incomplete polls before submitting', () => {
  const malformed = { ...legacy, poll: { ...legacy.poll, options: [legacy.poll.options[0], legacy.poll.options[0]] } }
  assert.equal(parsed(malformed).poll, undefined)
  const closed = { ...legacy, poll: { ...legacy.poll, closed: true } }
  assert.equal(makeVote(parsed(closed), [{ questionId: 'answer', optionIds: ['a'] }], ''), undefined)
  const data = parsed(form)
  for (const draft of [[], answer.slice(0, 1), [...answer, answer[0]],
    [{ questionId: 'name', text: 'a\x00b' }, answer[1]],
    [answer[0], { questionId: 'needs', optionIds: ['files', 'files'] }],
    [answer[0], { questionId: 'needs', optionIds: ['files', 'chats', 'notify'] }]]) {
    assert.equal(makeVote(data, draft, ''), undefined)
  }
  const large = { ...form, poll: { ...form.poll, questions: [
    { id: 'a', type: 'text', question: 'A', maxLength: 1200 },
    { id: 'b', type: 'text', question: 'B', maxLength: 1200 },
  ] } }
  assert.equal(makeVote(parsed(large), [
    { questionId: 'a', text: '话'.repeat(1200) }, { questionId: 'b', text: '话'.repeat(1200) },
  ], ''), undefined)
})

test('HarmonyOS distinguishes explicit rejection, throttling and ambiguous delivery', () => {
  assert.equal(feedbackOutcome(200, { ok: true }).state, 'accepted')
  assert.equal(feedbackOutcome(200).state, 'unknown')
  assert.equal(feedbackOutcome(0).state, 'unknown')
  assert.equal(feedbackOutcome(502, { error: 'feedback-content-unconfirmed' }).state, 'unknown')
  assert.equal(feedbackOutcome(401).state, 'rejected')
  assert.match(feedbackOutcome(429, { retryAfter: 45 }).message, /45 秒/)
  assert.match(feedbackOutcome(413, { error: 'collector-message-limit', max: 2000 }).message, /2000/)
})

test('HarmonyOS questionnaire payload is accepted by the real gateway and isolated collector', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  fs.writeFileSync(path.join(stack.tmpRoot, 'announcements.json'), JSON.stringify({ items: [form] }))
  const response = await fetch(stack.base + '/announcements.json')
  assert.equal(response.status, 200)
  const item = readAnnouncements(await response.json())[0]
  const payload = makeVote(item, answer, '0.6.27-rc.1')
  const post = body => fetch(stack.base + '/feedback', { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + stack.token } })
  const first = await post(payload)
  assert.equal(feedbackOutcome(first.status, await first.json()).state, 'accepted')
  assert.deepEqual(stack.records.feedback[0].answers, payload.answers)
  const second = await post(payload)
  assert.equal(feedbackOutcome(second.status, await second.json()).state, 'rejected')
  assert.equal(stack.records.feedback.length, 1)
})
