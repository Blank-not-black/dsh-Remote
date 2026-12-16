'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/SessionCatalog.ets')
const catalog = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))
const changes = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(
  readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/WorkspaceChanges.ets'), 'utf8'))))

test('HarmonyOS prioritizes the host pin set and incorporates the latest turn activity', async () => {
  const { arrangeSessions, sessionIds } = await catalog()
  const input = [
    { sessionId: 'first', createdAt: 10, updatedAt: 13 },
    { sessionId: 'now', createdAt: 2, updatedAt: 4 },
    { sessionId: 'pinned', createdAt: 3 },
    { sessionId: 'old' },
  ]
  const activity = new Map([['now', 19], ['first', 12]])
  assert.deepEqual(arrangeSessions(input, [], ['pinned'], activity, 'time')[0].ids, ['pinned', 'now', 'first', 'old'])
  assert.deepEqual(input.map(item => item.sessionId), ['first', 'now', 'pinned', 'old'])
  assert.deepEqual(sessionIds([]), [])
  assert.deepEqual(sessionIds(['pinned', 'pinned']), ['pinned'])
  assert.equal(sessionIds(undefined), undefined)
  assert.equal(sessionIds(['pinned', 1]), undefined)
})

test('HarmonyOS prefers registry membership and matches the deepest working directory at a path boundary', async () => {
  const { arrangeSessions } = await catalog()
  const workspaces = [
    { workspaceId: 'main', title: 'Main', path: 'C:\\Work\\App', sessionIds: ['membership', 'explicit'] },
    { workspaceId: 'nested', title: 'Nested', path: 'c:/Work/App/Packages' },
    { workspaceId: 'posix', title: 'POSIX', path: '/work/App' },
  ]
  const input = [
    { sessionId: 'pinned', workspaceId: 'main' },
    { sessionId: 'sibling', cwd: 'C:\\Work\\AppElse', updatedAt: 11 },
    { sessionId: 'lexical-case', cwd: '/work/app/project', updatedAt: 3 },
    { sessionId: 'explicit', workspaceId: 'nested', cwd: 'c:/Work/App', updatedAt: 6 },
    { sessionId: 'membership', cwd: 'C:/Work/App/Packages', updatedAt: 7 },
    { sessionId: 'deep', cwd: 'C:\\WORK\\APP\\packages\\client', updatedAt: 8 },
  ]
  const groups = arrangeSessions(input, workspaces, ['pinned'], new Map(), 'workspace')
  assert.deepEqual(groups.map(({ key, ids }) => [key, ids]), [
    ['pinned', ['pinned']], ['workspace:main', ['membership']], ['workspace:nested', ['deep', 'explicit']],
    ['other', ['sibling', 'lexical-case']],
  ])
})

test('HarmonyOS workspace groups use host order and append unmatched members by activity', async () => {
  const { arrangeSessions } = await catalog()
  const items = [{ workspaceId: 'one', path: '/one', sessionIds: ['first', 'pinned', 'second', 'deleted'] }]
  const input = [
    { sessionId: 'first', workspaceId: 'one', updatedAt: 1 },
    { sessionId: 'pinned', workspaceId: 'one', updatedAt: 2 },
    { sessionId: 'second', workspaceId: 'one', updatedAt: 3 },
    { sessionId: 'extra-old', cwd: '/one', updatedAt: 4 },
    { sessionId: 'extra-new', cwd: '/one/src', updatedAt: 5 },
  ]
  assert.deepEqual(arrangeSessions(input, items, ['pinned'], new Map(), 'workspace').map(group => group.ids),
    [['pinned'], ['first', 'second', 'extra-new', 'extra-old']])
  assert.deepEqual(arrangeSessions(input, items, ['pinned'], new Map(), 'time')[0].ids,
    ['pinned', 'extra-new', 'extra-old', 'second', 'first'])
})

test('HarmonyOS workspace writes validate the current registration and confirm the canonical result', async () => {
  const { planWorkspace, workspaceConfirmed } = await changes()
  const one = { workspaceId: 'one', title: 'One', path: '/work/one', sessionIds: ['a', 'b'] }
  const two = { workspaceId: 'two', title: 'Two', path: 'D:\\Projects\\Two' }
  const items = [one, two]
  const rename = { action: 'rename', workspaceId: 'one', value: 'Updated', previousTitle: 'One' }
  const remove = { action: 'remove', workspaceId: 'one', previousMembers: ['b', 'a'] }
  const named = planWorkspace(items, rename).change
  assert.equal(workspaceConfirmed(items, named), false)
  assert.equal(workspaceConfirmed([{ ...one, title: 'Updated' }, two], named), true)
  assert.equal(planWorkspace(items, { ...rename, previousTitle: 'Stale' }).change, undefined)
  assert.equal(planWorkspace(items, { ...rename, value: '  Two  ' }).change, undefined)
  assert.equal(planWorkspace(items, { ...remove, previousMembers: ['a'] }).change, undefined)
  assert.equal(workspaceConfirmed([two], planWorkspace(items, remove).change), true)
  assert.equal(planWorkspace(items, { action: 'create', value: 'relative/project' }).change, undefined)
  const created = planWorkspace(items, { action: 'create', value: 'd:/PROJECTS/two/' }).change
  assert.equal(workspaceConfirmed(items, created), true)
  assert.equal(workspaceConfirmed(items, { ...created, value: 'D:/alias' }, 'two'), true)
  assert.equal(workspaceConfirmed(items, created, 'replacement'), false)
})

test('HarmonyOS workspace moves only within the current host lists and verifies adjacency', async () => {
  const { planWorkspace, workspaceConfirmed } = await changes()
  const one = { workspaceId: 'one', sessionIds: ['a', 'b', 'c'] }
  const two = { workspaceId: 'two', sessionIds: ['d'] }
  const three = { workspaceId: 'three' }
  const items = [one, two, three]
  const move = { action: 'workspace-order', workspaceId: 'one', direction: 1 }
  const between = planWorkspace(items, move).change
  assert.equal(between.before, 'three')
  assert.equal(workspaceConfirmed(items, between), false)
  assert.equal(workspaceConfirmed([two, one, three], between), true)
  const toEnd = planWorkspace([two, one, three], move).change
  assert.equal(toEnd.before, undefined)
  assert.equal(workspaceConfirmed([two, three, one], toEnd), true)
  const sessionMove = { action: 'session-order', workspaceId: 'one', sessionId: 'b', direction: -1 }
  const beforeFirst = planWorkspace(items, sessionMove).change
  assert.equal(beforeFirst.before, 'a')
  assert.equal(workspaceConfirmed([{ ...one, sessionIds: ['b', 'a', 'c'] }], beforeFirst), true)
  assert.equal(planWorkspace(items, { ...sessionMove, sessionId: 'd' }).change, undefined)
  assert.equal(planWorkspace(items, { ...sessionMove, sessionId: 'a' }).change, undefined)
})
