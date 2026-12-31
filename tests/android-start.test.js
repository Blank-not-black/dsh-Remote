'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const vm = require('node:vm')
const dir = join(__dirname, '../public')
const read = file => fs.readFileSync(file, 'utf8')
const tools = import('../scripts/android-start.mjs')

test('Android local startup groups preserve script order, stylesheet paths and the build stamp', async () => {
  const { androidStartFiles } = await tools
  const outputs = androidStartFiles(dir)
  const entry = outputs.get('android-start.html')
  const source = read(join(dir, 'index.html'))
  const { buildId } = JSON.parse(read(join(dir, 'build.json')))
  assert.doesNotMatch(entry, /dsr-pack=/)
  const refs = html => [...html.matchAll(/(?:src|href)="([^"]+\.(?:css|js))\?dsr-build=([a-f0-9]+)"/g)]
  assert.ok(refs(entry).length < refs(source).length / 2)
  const groups = require('../lib/page-assets.cjs').pageAssetGroups(buildId)
  const expanded = []
  for (const [, file, stamp] of refs(entry)) {
    assert.equal(stamp, buildId)
    const name = file.match(/(?:^|\/)dsr-android-([a-z-]+)\./)?.[1]
    if (!name) { expanded.push(file); continue }
    const group = groups.get(name)
    expanded.push(...group.files)
    const result = outputs.get(file)
    assert.ok(result)
    if (group.ext === 'js') {
      new vm.Script(result)
      for (const child of group.files) assert.ok(result.includes(read(join(dir, child))))
    } else {
      const urls = (file, css) => [...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)]
        .map(match => new URL(match[1], 'http://localhost/' + file).href)
      assert.deepEqual(urls(file, result), group.files.flatMap(child => urls(child, read(join(dir, child)))))
    }
  }
  assert.deepEqual(expanded, refs(source).map(match => match[1]))
  const icons = '<script type="module" src="morphicons-init.js?dsr-build=' + buildId + '"'
  assert.ok(source.includes(icons + '>'))
  assert.deepEqual(entry.match(/<script\b[^>]*\sasync\b[^>]*>/g), [icons + ' async>'])
  for (const tag of ['<script defer src="md.js?', '<script type="module" src="morphicons-init.js?',
    '<script src="cache-upgrade.js?', '<script src="theme.js?', '<script src="app.js?']) assert.ok(entry.includes(tag))
})

test('Capacitor startup selection is local, repeatable and only set after a successful build', async t => {
  const { prepareAndroidStart } = await tools
  const root = fs.mkdtempSync(join(tmpdir(), 'dsh-android-start-'))
  t.after(() => fs.rmSync(root, { recursive:true, force:true }))
  const assets = join(root, 'public'), config = join(root, 'capacitor.config.json')
  fs.mkdirSync(assets)
  const id = 'b'.repeat(64)
  const html = '<meta name="dsh-remote-build" content="' + id + '">' +
    ['workflow','sponsor-entry'].map(name => '<script src="' + name + '.js?dsr-build=' + id + '"></script>').join('\n')
  fs.writeFileSync(config, JSON.stringify({server:{androidScheme:'http'}}))
  fs.writeFileSync(join(assets, 'index.html'), html)
  fs.writeFileSync(join(assets, 'build.json'), JSON.stringify({buildId:'c'.repeat(64)}))
  assert.throws(() => prepareAndroidStart(root), /does not match/)
  fs.writeFileSync(join(assets, 'build.json'), JSON.stringify({buildId:id}))
  assert.throws(() => prepareAndroidStart(root), /ENOENT/)
  assert.equal(JSON.parse(read(config)).server.appStartPath, undefined)
  for (const name of ['workflow','sponsor-entry']) fs.writeFileSync(join(assets, name + '.js'), 'const local = 1')
  prepareAndroidStart(root)
  prepareAndroidStart(root)
  assert.deepEqual(JSON.parse(read(config)).server, {androidScheme:'http',appStartPath:'/android-start.html'})
  assert.equal(read(join(assets,'index.html')), html)
  new vm.Script(read(join(assets, 'dsr-android-actions.js')))
  fs.writeFileSync(config, JSON.stringify({server:{appStartPath:'/custom.html'}}))
  assert.throws(() => prepareAndroidStart(root), /Cannot override/)
})
