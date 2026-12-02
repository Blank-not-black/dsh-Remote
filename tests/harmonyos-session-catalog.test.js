'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const service = join(__dirname, '../harmonyos-next/entry/src/main/ets/services/SessionCatalog.ets')
const catalog = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(service, 'utf8'))))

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
