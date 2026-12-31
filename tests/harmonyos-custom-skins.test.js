'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const web = require('../public/skins/custom/pack.js')
const source = name => readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services', name + '.ets'), 'utf8')
const code = ['Appearance', 'CustomSkinFormat', 'CustomSkinLibrary']
  .map(name => stripTypeScriptTypes(source(name).replace(/^import [^\n]+/gm, '').replace(/^export /gm, ''))).join('\n')
const util = {
  TextEncoder: class { encodeInto (value) { return new TextEncoder().encode(value) } },
  Base64Helper: class {
    encodeToStringSync (value) { return Buffer.from(value).toString('base64') }
    decodeSync (value) { return Uint8Array.from(Buffer.from(value, 'base64')) }
  }
}
const context = { filesDir: 'test' }
const load = (files = new Map()) => {
  const image = { createImageSource: () => ({
    getImageInfo: async () => ({ size: { width: 1, height: 1 } }), release: async () => {},
    createPixelMap: async () => ({ release: async () => {} })
  }) }
  const fileIo = {
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) },
    unlink: async path => files.delete(path),
    listFile: async () => [...files.keys()].map(s => s.split('/').at(-1))
  }
  return Function('util', '$r', 'fileIo', 'image', 'readDocument', 'writeDocument', code +
    '\nreturn {SKINS,SKIN_IMAGES,SKIN_BYTES,SKIN_LIMIT,parseSkin,packSkin,palette,validPalette,customSkinId,' +
    'saveSkin,installedSkins,restoreSkin,removeSkin,customPack,customIcon,skinControlSlot}')(
    util, k => k, fileIo, image, async path => files.get(path), async (path, text) => files.set(path, text))
}
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
function makePack (skin, revision = 1) {
  return {
    schema: 'dsh-skin', version: 1, id: 'sample', name: '深蓝', revision, mode: skin.dark ? 'dark' : 'light',
    colors: { background: skin.canvas, panel: skin.surface, text: skin.ink, muted: skin.muted,
      accent: skin.accent, onAccent: skin.onAccent },
    radius: 7, pattern: 'grid', images: { wallpaper: png, chat: png },
    wallpaper: { fit: 'tile', opacity: 24, x: 30, y: 10, tileSize: 80 }
  }
}

test('both mobile editor presets round-trip through the existing web skin v1 contract', () => {
  const a = load()
  assert.equal(a.SKIN_BYTES, web.MAX_BYTES)
  assert.deepEqual(a.SKIN_IMAGES, web.slots.filter(slot => !web.tabletSlots.includes(slot)))
  for (const skin of [a.SKINS[0], a.SKINS[2]]) {
    const pack = makePack(skin)
    const file = JSON.stringify(pack)
    assert.deepEqual(a.parseSkin(file), web.parse(file))
    assert.deepEqual(web.parse(JSON.stringify(a.parseSkin(file))), pack)
  }
})

test('HarmonyOS 6277 and web v1 agree on every slot, including rejection of v2 tablet artwork', () => {
  const a = load()
  for (const slot of web.slots) {
    const skin = { ...makePack(a.SKINS[0]), images: { [slot]: png } }
    const file = JSON.stringify(skin)
    if (web.tabletSlots.includes(slot)) {
      assert.throws(() => web.parse(file), slot)
      assert.throws(() => a.parseSkin(file), slot)
      assert.equal(web.parse(JSON.stringify({ ...skin, version: 2 })).images[slot], png)
    } else {
      assert.deepEqual(a.parseSkin(file), web.parse(file), slot)
    }
  }
})

test('bad paths, unknown fields, remote assets, unsafe contrast and oversized images never reach image decoding', () => {
  const a = load()
  const pack = makePack(a.SKINS[0])
  const large = Buffer.from(png.split(',')[1], 'base64')
  large.writeUInt32BE(4096, 16)
  const external = { chat: 'https://test.invalid/file.png' }
  for (const patch of [{ schema: 'other' }, { version: 2 }, { id: '../other' }, { revision: -1 }, { mode: 'light' },
    { name: '<svg>' }, { name: '\u202eabc' }, { html: 'unsafe' }, { pattern: 'button' },
    { colors: { ...pack.colors, muted: pack.colors.panel } }, { colors: { ...pack.colors, onAccent: pack.colors.accent } },
    { radius: 25 }, { images: external }, { images: { other: png } }, { images: { chat: png + '=' } },
    { images: { chat: web.prefix + large.toString('base64') } }, { wallpaper: { opacity: 120 } },
    { wallpaper: { fit: 'none' } }, { wallpaper: { tileSize: 1 } }]) {
    assert.throws(() => a.parseSkin(JSON.stringify({ ...pack, ...patch })), JSON.stringify(patch))
  }
  assert.throws(() => a.parseSkin(JSON.stringify(pack) + ' '.repeat(a.SKIN_BYTES)))
  assert.equal(a.customSkinId('custom:../folder@1'), '')
})

test('private library preserves versions, reloads palette at startup and forgets removed artwork', async () => {
  const files = new Map()
  const a = load(files)
  const draft = makePack(a.SKINS[0])
  const key = a.packSkin(draft).id
  assert.equal(a.SKINS.length, 14)
  await a.saveSkin(context, draft, 0)
  assert.equal(a.validPalette(key), key)
  assert.equal(a.palette(key).radius, 7)
  assert.equal(a.customIcon(key, 'chat'), png)
  assert.equal(a.customIcon(key, 'send'), '')
  await assert.rejects(a.saveSkin(context, draft, 1), /STALE/)
  const update = makePack(a.SKINS[2], 2)
  await assert.rejects(a.saveSkin(context, update, 0), /STALE/)
  await a.saveSkin(context, update, 1)
  const current = a.packSkin(update).id
  assert.equal(a.customPack(key), undefined)
  assert.equal(a.customIcon(current, 'chat'), png)
  assert.deepEqual([...files.keys()], ['test/user-skin-sample.json'])
  files.set('test/user-skin-broken.json', 'not a skin')
  const b = load(files)
  assert.equal(await b.restoreSkin(context, key), current)
  assert.equal((await b.installedSkins(context)).length, 1)
  await b.removeSkin(context, current)
  assert.equal(b.customIcon(current, 'chat'), '')
  assert.notEqual(b.validPalette(current), current)
  assert.equal((await b.installedSkins(context)).length, 0)
  assert.equal(b.SKINS.length, 14)
})

test('library size cap does not block replacement or allow silent overwrite', async () => {
  const a = load()
  const pack = makePack(a.SKINS[0])
  for (let i = 0; i < a.SKIN_LIMIT; i++) await a.saveSkin(context, { ...pack, id: 'slot-' + i }, 0)
  await assert.rejects(a.saveSkin(context, pack, 0), /FULL/)
  await a.saveSkin(context, { ...pack, id: 'slot-1', revision: 2 }, 1)
  assert.equal((await a.installedSkins(context)).length, a.SKIN_LIMIT)
})

test('Android skin slots cover tabs, tools, settings and composer controls without inferring from titles', () => {
  const { SKIN_IMAGES, skinControlSlot } = load()
  const controls = ['open_device_hub','open_cloud_relay','open_host_tools','tool_extensions','open_plugins',
    'open_operation_receipts','open_appearance','open_notification_settings','open_app_about',
    'open_connection_status','open_host_schedule','open_model_providers']
  const slots = new Set(['wallpaper','portrait','avatar','chat','files','more','commands','attachment','send','back',
    ...controls.map(skinControlSlot)])
  assert.deepEqual([...slots].sort(),[...SKIN_IMAGES].sort())
  assert.equal(skinControlSlot('constructor'),'')
  assert.equal(skinControlSlot('我的设备'),'')
  const file = name => readFileSync(join(__dirname,'../harmonyos-next/entry/src/main/ets',name+'.ets'),'utf8')
  for (const slot of ['avatar','commands','send','attachment']) assert.ok(file('pages/Index').includes("customIcon(this.paletteId, '"+slot+"')"))
  assert.match(file('pages/Index'), /iconImage: customIcon\(this\.paletteId, skinControlSlot\(entry\.controlId\)\)/)
  assert.match(file('components/UiKit'), /Image\(this\.iconImage\)/)
})
