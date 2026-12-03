'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { stripTypeScriptTypes } = require('node:module')
const { join } = require('node:path')
const test = require('node:test')

const source = readFileSync(join(__dirname, '../harmonyos-next/entry/src/main/ets/services/ChatImageFormat.ets'), 'utf8')
const load = () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))
const id = 'sha256:' + 'a'.repeat(64)

test('HarmonyOS recognizes only the allowed raster signatures and rejects non-image data', async () => {
  const { imageFormat } = await load()
  assert.equal(imageFormat(Buffer.from('89504e470d0a1a0a', 'hex')), 'image/png')
  assert.equal(imageFormat(Buffer.from('ffd8ff', 'hex')), 'image/jpeg')
  assert.equal(imageFormat(Buffer.from('GIF89a')), 'image/gif')
  assert.equal(imageFormat(Buffer.from('RIFF0000WEBP')), 'image/webp')
  assert.equal(imageFormat(Buffer.from('RIFF0000WAVE')), '')
  assert.equal(imageFormat(Buffer.from('<svg></svg>')), '')
  assert.equal(imageFormat(Buffer.from('89504e470d0a1a', 'hex')), '')
})

test('HarmonyOS separates verified reference metadata from legacy inline image data', async () => {
  const { conversationImage, imageReference } = await load()
  const ref = { attachmentId: id, mediaType: 'image/png', width: 4, height: 3, bytes: 45, name: 'fixture.png' }
  const projected = conversationImage({ type: 'image', attachment: { ...ref, path: '/local/file', url: 'https://external.invalid' } })
  assert.deepEqual(projected, { name: 'fixture.png', attachment: ref })
  assert.equal(conversationImage({ type: 'image', attachment: { attachmentId: 'https://external.invalid' } }), undefined)
  assert.equal(imageReference({ ...ref, mediaType: 'image/svg+xml' }), undefined)
  assert.equal(imageReference({ ...ref, bytes: 8 * 1024 * 1024 }), undefined)
  assert.equal(imageReference({ ...ref, width: -1 }), undefined)
  assert.deepEqual(conversationImage({ type: 'image', filename: '../old.png', data: 'eA==' }),
    { name: '.._old.png', mediaType: 'image/png', data: 'eA==' })
  assert.equal(conversationImage({ type: 'image', data: 'https://external.invalid/image.png' }), undefined)
})

test('HarmonyOS bounds encoded images before native decoding', async () => {
  const { imageBytes, MAX_VIEW_IMAGE_BYTES } = await load()
  assert.equal(imageBytes('eA=='), 1)
  assert.equal(imageBytes('eHg='), 2)
  assert.equal(imageBytes('eHh4'), 3)
  assert.equal(imageBytes('eH==eA='), 0)
  assert.equal(imageBytes('eA'), 0)
  assert.equal(imageBytes(' A=='), 0)
  assert.equal(imageBytes('AAAA'.repeat(MAX_VIEW_IMAGE_BYTES / 3)), MAX_VIEW_IMAGE_BYTES)
  assert.equal(imageBytes('AAAA'.repeat(MAX_VIEW_IMAGE_BYTES / 3 + 1)), 0)
})
