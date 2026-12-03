'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

function load(name) {
  const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8')
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
}

test('HarmonyOS slash suggestions match a prefix, and classify complete command lines without treating paths as commands', async () => {
  const { slashPrefix, slashName, slashCanBecomeMessage } = await load('SlashCommands')
  assert.equal(slashPrefix(' /Br'), 'br')
  assert.equal(slashPrefix('/'), '')
  assert.equal(slashPrefix('/brief '), undefined)
  assert.equal(slashName(' /Brief some text '), 'brief')
  assert.equal(slashName('/home/project'), '')
  assert.equal(slashName('message /brief'), '')
  for (const name of ['permission', 'compact', 'plan', 'export']) assert.equal(slashCanBecomeMessage(name), false)
  assert.equal(slashCanBecomeMessage('normal-skill'), true)
})

test('HarmonyOS merges scoped host commands and skills, prioritizing the host command on duplicate names', async () => {
  const { slashCatalog } = await load('SlashCommands')
  const entries = slashCatalog([{ name: 'brief', hint: 'topic', description: 'x'.repeat(600) }, { name: 'export' },
    { name: 'bad/name' }, { name: 'evil\\ntext' }, null],
  [{ name: 'brief', description: 'shadow' }, { name: 'review' }])
  assert.deepEqual(entries.map(item => [item.name, item.skill]), [['brief', false], ['export', false], ['review', true]])
  assert.equal(entries[0].hint, 'topic')
  assert.equal(entries[0].description.length, 500)
})

test('HarmonyOS accepts only status bound to the started command operation', async () => {
  const { sameCommandOperation, samePlanCommand } = await load('PlanMode')
  const initial = { id: 'one', command: 'brief', active: true, phase: 'running', startedAt: 1 }
  const terminal = { ...initial, active: false, phase: 'complete' }
  assert.equal(sameCommandOperation('brief', initial, terminal), true)
  assert.equal(sameCommandOperation('brief', initial, { ...terminal, id: 'two' }), false)
  assert.equal(sameCommandOperation('brief', initial, { ...terminal, command: 'new' }), false)
  assert.equal(sameCommandOperation('brief', { startedAt: 3 }, { startedAt: 3 }), true)
  assert.equal(sameCommandOperation('brief', {}, {}), false)
  assert.equal(samePlanCommand({ ...initial, command: 'plan' }, terminal), false)
})
