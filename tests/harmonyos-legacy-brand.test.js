'use strict'
const assert = require('node:assert/strict')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')

const project = join(__dirname, '..', 'harmonyos')
const icon = 'resources/base/media/remote_icon.svg'
const reference = readFileSync(join(project, '..', 'harmonyos-next', 'AppScope', icon))
const legacy = file => readFileSync(join(project, file), 'utf8')

test('legacy HarmonyOS app, ability and splash use the official HarmonyOS vector byte for byte', () => {
  for (const scope of ['AppScope', 'entry/src/main']) {
    assert.deepEqual(readFileSync(join(project, scope, icon)), reference)
    assert(!existsSync(join(project, scope, 'resources/base/media/layered_image.json')))
  }
  const app = legacy('AppScope/app.json5')
  const entry = legacy('entry/src/main/module.json5')
  assert.match(app, /"icon"\s*:\s*"\$media:remote_icon"/)
  assert.match(entry, /"icon"\s*:\s*"\$media:remote_icon"/)
  assert.match(entry, /"startWindowIcon"\s*:\s*"\$media:remote_icon"/)
  assert.doesNotMatch(app + entry, /\$media:(?:layered_image|foreground|background|startIcon)\b/)
})

test('legacy icon synchronization copies the official SVG and keeps the retired assets out of the app', () => {
  const generator = legacy('gen-icon.ps1')
  assert.match(generator, /harmonyos-next\/AppScope\/resources\/base\/media\/remote_icon\.svg/)
  assert.match(generator, /Copy-Item -LiteralPath \$original -Destination \$target/)
  assert.doesNotMatch(generator, /System\.Drawing|Draw-Logo|public\/icon\.svg|\.png\b/i)
  const options = legacy('entry/build-profile.json5')
  const patterns = JSON.parse(options.match(/"ignoreResourcePattern"\s*:\s*(\[[^\]]+\])/)[1])
  for (const filename of ['foreground.png', 'background.png', 'startIcon.png']) {
    assert(patterns.includes(filename), filename)
  }
})
