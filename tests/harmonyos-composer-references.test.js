'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')

const root = path.join(__dirname, '../harmonyos-next/entry/src/main/ets')
const read = name => fs.readFileSync(path.join(root, name), 'utf8')
const code = read('services/ComposerReferences.ets').replace(/\bexport /g, '')
const page = read('pages/Index.ets')
const controller = page.slice(page.indexOf('  private canReference('), page.indexOf('  private async loadSlashCatalog('))
const { referenceAt, openReference, insertReference, editedCaret, fileReferenceRows, sessionReferenceRows, Page } =
  Function('return ' + stripTypeScriptTypes(`(function () {
    ${code}
    class Page { ${controller} }
    return { referenceAt, openReference, insertReference, editedCaret, fileReferenceRows, sessionReferenceRows, Page };
  })()`))()

const selection = caret => ({ start: caret, end: caret })
const file = (path, kind = 'file') => ({ path, kind })
const encode = id => Buffer.from(JSON.stringify(id)).toString('base64url')

test('HarmonyOS recognizes bounded references at the cursor and never replaces content around the token', () => {
  assert.equal(referenceAt('jane@example.test'), undefined)
  assert.equal(referenceAt('/plan @path'), undefined)
  assert.equal(referenceAt('just a @doc', { start: 8, end: 11 }), undefined)
  assert.equal(referenceAt('@[Quoted](dsh-session:ImFiYyI)', selection(1)), undefined)
  const draft = '先检查 @docs/existing.txt 然后回复'
  const edit = referenceAt(draft, selection(draft.indexOf('/existing')))
  assert.equal(edit.query, 'docs')
  assert.equal(draft.slice(edit.start, edit.end), '@docs/existing.txt')
  const row = fileReferenceRows([file('docs/配 对.txt')])[0]
  const chosen = insertReference(edit, row)
  assert.equal(chosen.text, '先检查 @"docs/配 对.txt" 然后回复')
  assert.equal(chosen.text.slice(chosen.caret), '然后回复')
  assert.equal(editedCaret('前缀 @do 后缀', '前缀 @docs 后缀'), '前缀 @docs'.length)
  assert.equal(referenceAt('@' + 'x'.repeat(300)), undefined)
})

test('HarmonyOS leaves a directory editable while preserving a finished quoted path for sending', () => {
  const files = fileReferenceRows([file('with spaces', 'directory'), file('with spaces/read me.md')])
  const step = insertReference(openReference('查一下 @w 后缀', selection('查一下 @w'.length)), files[0])
  assert.equal(step.text, '查一下 @"with spaces/" 后缀')
  const more = referenceAt(step.text, selection(step.caret))
  assert.equal(more.query, 'with spaces/')
  assert.equal(insertReference(more, files[1]).text, '查一下 @"with spaces/read me.md" 后缀')
  assert.equal(insertReference(openReference('替换这段', { start: 2, end: 4 }), files[1]).text, '替换 @"with spaces/read me.md" ')
})

test('HarmonyOS accepts valid Host file paths and canonical session references and rejects malformed or denied rows', () => {
  const files = fileReferenceRows([file('src', 'directory'), file('src/', 'directory'), file('src/main.ets'),
    file('path\nnext'), file('path"quote'), file('missing', 'other'), { ...file('denied'), allowed: false }])
  assert.deepEqual(files.map(item => item.value), ['src/', 'src/main.ets'])
  const id = '会话-a'
  const mention = '@[Report \\] title](dsh-session:' + encode(id) + ')'
  const row = { sessionId: id, displayTitle: 'Report ] title', mention, cwd: '/host/project' }
  const refs = sessionReferenceRows([row, row, { ...row, sessionId: 'other' }, { ...row, mention: '@https://invalid.test' },
    { ...row, denied: true }], encode)
  assert.deepEqual(refs, [{ kind: 'session', label: 'Report ] title', detail: '/host/project', value: mention }])
  assert.equal(insertReference(openReference('请参考 '), refs[0]).text, '请参考 ' + mention + ' ')
})

test('HarmonyOS reference results cannot cross queries or sessions, and a losing catalog does not erase the other', async () => {
  const c = new Page()
  const firstSession = { sessionId: 'first' }
  const secondSession = { sessionId: 'second' }
  let resolveFiles
  const wait = new Promise(resolve => { resolveFiles = resolve })
  const gateway = { composerFiles: () => wait, composerSessions: async () => { throw new Error('legacy catalog') } }
  Object.assign(c, {
    gateway, active: firstSession, visible: true, draft: '@old', isActiveReadOnly: () => false,
    activeSlash: () => undefined, referenceGeneration: 3, referenceEdit: referenceAt('@old'),
    referenceFiles: { phase: 'loading', rows: [] }, referenceSessions: { phase: 'loading', rows: [] },
  })
  const stale = c.readReferences(gateway, firstSession, 'old', 3, true)
  c.active = secondSession
  c.draft = '@now'
  c.referenceEdit = referenceAt('@now')
  c.referenceGeneration = 4
  await c.readReferences(gateway, secondSession, 'now', 4, false)
  assert.equal(c.referenceSessions.phase, 'unavailable')
  resolveFiles(fileReferenceRows([file('old-only.md')]))
  await stale
  assert.deepEqual(c.referenceFiles.rows, [])
  gateway.composerFiles = async () => fileReferenceRows([file('new.md')])
  await c.readReferences(gateway, secondSession, 'now', 4, true)
  assert.equal(c.referenceFiles.rows[0].value, 'new.md')
  assert.equal(c.referenceSessions.phase, 'unavailable')
})
