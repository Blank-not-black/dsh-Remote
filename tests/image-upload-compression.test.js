'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')

const script = fs.readFileSync(require.resolve('../public/chat-files.js'), 'utf8')

function raster(chunks) {
  return new File([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks.map(name => {
    const chunk = Buffer.alloc(12)
    chunk.write(name, 4, 4, 'ascii')
    return chunk
  }), Buffer.alloc(80)], 'picture.png', { type: 'image/png', lastModified: 123 })
}

function fixture(encode) {
  const renders = []
  const canvas = {
    getContext() { return { drawImage: () => renders.push([canvas.width, canvas.height]) } },
    toBlob(callback, type, quality) { callback(encode(type, quality, canvas.width)) },
  }
  let decoded = 0, closed = 0
  const window = {
    File,
    document: { createElement: () => canvas },
    createImageBitmap() {
      decoded++
      return { width: 4000, height: 2000, close: () => closed++ }
    },
  }
  vm.runInNewContext(script, { window })
  return { compress: window.DshChatFiles.compressImage, renders, counts: () => [decoded, closed] }
}

test('static PNG uses WebP when PNG exceeds the cap and leaves the original file intact', async () => {
  const { compress, counts, renders } = fixture(type => new Blob([Buffer.alloc(type === 'image/png' ? 70 : 50)], { type }))
  const input = raster(['IHDR', 'IDAT'])
  const result = await compress(input, 60)
  assert.equal(result.size, 50)
  assert.equal(result.type, 'image/webp')
  assert.equal(result.name, 'picture.webp')
  assert.equal(result.lastModified, input.lastModified)
  assert.equal(input.name, 'picture.png')
  assert.ok(input.size > 60)
  assert.deepEqual(renders, [[3072, 1536]])
  assert.deepEqual(counts(), [1, 1])
})

test('an image at the limit is unchanged, and animated PNG, WebP and GIF are preserved', async () => {
  const { compress, counts } = fixture(() => assert.fail('unexpected encoding'))
  const png = raster(['IHDR', 'IDAT'])
  assert.equal(await compress(png, png.size), png)
  const webp = Buffer.alloc(88)
  webp.write('RIFF', 0)
  webp.write('WEBPVP8X', 8)
  webp[20] = 2
  for (const input of [raster(['IHDR', 'acTL', 'IDAT']), new File([webp], 'motion.webp'), new File(['GIF89a', Buffer.alloc(80)], 'motion.gif')]) {
    assert.equal(await compress(input, 50), null)
  }
  assert.deepEqual(counts(), [0, 0])
})

test('oversized JPEG is downscaled further when quality changes alone cannot reach the cap', async () => {
  const { compress, counts, renders } = fixture((type, quality, width) => new Blob([Buffer.alloc(width >= 3000 ? 70 : 49)], { type }))
  const input = new File([Buffer.from([255, 216, 255]), Buffer.alloc(80)], 'picture.jpg', { type: 'image/jpeg' })
  const result = await compress(input, 50)
  assert.equal(result.name, input.name)
  assert.equal(result.type, input.type)
  assert.equal(result.size, 49)
  assert.deepEqual(renders, [[3072, 1536], [2212, 1106]])
  assert.deepEqual(counts(), [1, 1])
})
