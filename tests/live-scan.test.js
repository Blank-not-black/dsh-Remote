'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const jsQR = require('../public/jsqr.min.js')
const read = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8')
const app = read('app.js')
const source = app.slice(app.indexOf('let jsqrLoading = null'), app.indexOf('function bindNativeLinks()'))
const flush = () => new Promise(resolve => setImmediate(resolve))
const payload = 'dshremote://pair?server=http%3A%2F%2F127.0.0.1%3A8787&token=fake-test-only'

function scanner({ detect, decode = jsQR, worker, camera, width = 960, height = 720 } = {}) {
  const timers = new Map(), draws = [], tracks = [], actions = []
  let now = 0, id = 0, frame
  const video = { videoWidth: width, videoHeight: height, readyState: 4, play: async () => {} }
  const status = {}, modal = { classList: { add() {}, remove() {} } }
  const buttons = {}
  const elements = { 'scan-live-video': video, 'scan-live-status': status, 'modal-scan-live': modal }
  const canvas = {
    drawImage(_, x, y, w, h, dx, dy, outW, outH) { draws.push([x, y, w, h, outW, outH]) },
    getImageData(_, __, w, h) {
      const [sx, sy, sw, sh] = draws.at(-1)
      const data = new Uint8ClampedArray(w * h * 4)
      if (frame) {
        assert.equal(w, sw)
        assert.equal(h, sh)
        for (let y = 0; y < h; ++y) {
          const at = ((sy + y) * width + sx) * 4
          data.set(frame.subarray(at, at + w * 4), y * w * 4)
        }
      }
      return { data }
    }
  }
  const getUserMedia = camera || (async () => {
    const track = { stops: 0, stop() { ++this.stops } }
    tracks.push(track)
    return { getTracks: () => [track] }
  })
  const c = vm.createContext({
    $: key => elements[key] || { addEventListener(_, fn) { buttons[key] = fn } },
    navigator: { mediaDevices: { getUserMedia } }, t: key => key,
    CAP: { isNativePlatform: () => true, Plugins: { Camera: {
      getPhoto: async ({ source }) => { actions.push([source, video.srcObject]); return null }
    } } },
    toast: msg => actions.push(msg),
    document: { baseURI: 'https://localhost/', querySelector: () => null, createElement: () => ({ getContext: () => canvas }) },
    setTimeout(fn, delay) { timers.set(++id, { at: now + delay, fn }); return id },
    clearTimeout(key) { timers.delete(key) },
    jsQR: decode, URL, Blob, Worker: worker,
    BarcodeDetector: detect && class { detect(video) { return detect(video) } }
  })
  c.window = c
  vm.runInContext(source, c)
  const events = app.split('\n').filter(line => line.includes("$('scan-live-") && line.includes('addEventListener'))
  vm.runInContext(events.join('\n'), c)
  async function tick(ms) {
    await flush()
    const end = now + ms
    for (;;) {
      const first = [...timers].sort((a, b) => a[1].at - b[1].at)[0]
      if (!first || first[1].at > end) break
      timers.delete(first[0])
      now = first[1].at
      first[1].fn()
      await flush()
    }
    now = end
  }
  return { c, tick, timers, draws, tracks, status, video, buttons, actions, setFrame(data) { frame = data } }
}

test('系统识别器命中时不做额外的画布解码', async () => {
  const h = scanner({ detect: async () => [{ rawValue: payload }] })
  assert.equal(await h.c.scanPairLive(), payload)
  assert.equal(h.draws.length, 0)
  assert.equal(h.tracks[0].stops, 1)
  assert.equal(h.timers.size, 0)
})

for (const [reason, detect] of [
  ['返回空结果', async () => []],
  ['抛错', async () => { throw Error('unsupported frame') }],
  ['一直未返回', () => new Promise(() => {})]
]) {
  test('系统识别器' + reason + '时能切到 jsQR', async () => {
    const h = scanner({ detect, decode: () => ({ data: payload }) })
    const result = h.c.scanPairLive()
    await h.tick(3000)
    assert.equal(h.draws.length, 1)
    assert.equal(await result, payload)
    assert.equal(h.timers.size, 0)
  })
}

test('用随包编码器和 jsQR 识别超出取景框的二维码，保留低成本中心取帧', async () => {
  const scope = {}
  vm.runInNewContext(read('qrcode.min.js'), scope)
  const qr = scope.qrcode(0, 'M')
  qr.addData(payload)
  qr.make()
  const width = 720, scale = 15, side = qr.getModuleCount() * scale
  const offset = Math.floor((width - side) / 2)
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255)
  for (let y = 0; y < side; ++y) for (let x = 0; x < side; ++x) {
    if (!qr.isDark(Math.floor(y / scale), Math.floor(x / scale))) continue
    const at = ((offset + y) * width + offset + x) * 4
    pixels.fill(0, at, at + 3)
  }
  const h = scanner({ width, height: width })
  h.setFrame(pixels)
  const result = h.c.scanPairLive()
  await h.tick(1000)
  assert.deepEqual(h.draws[0], [130, 130, 460, 460, 460, 460])
  assert.deepEqual(h.draws.at(-1), [0, 0, 720, 720, 720, 720])
  assert.equal(await result, payload)
  assert.equal(h.timers.size, 0)
})

test('竖屏偶尔解码等比缩小的整帧，长时间未命中后提示调整距离，取消释放资源', async () => {
  const h = scanner({ width: 960, height: 1280, decode: () => null })
  void h.c.scanPairLive()
  await h.tick(250)
  assert.equal(h.status.textContent, 'scan.liveHint')
  await h.tick(7000)
  assert.equal(h.status.textContent, 'scan.liveRetry')
  const wide = h.draws.filter(([x, y]) => x === 0 && y === 0)
  assert.ok(wide.length > 0 && wide.length < h.draws.length / 2)
  for (const [, , sw, sh, w, h] of wide) {
    assert.deepEqual([sw, sh], [960, 1280])
    assert.ok(h <= 960 && h >= 720 && w / h === 0.75)
  }
  h.buttons['scan-live-cancel']()
  assert.equal(h.video.srcObject, null)
  assert.equal(h.tracks[0].stops, 1)
  assert.equal(h.timers.size, 0)
})

for (const failure of ['import', 'timeout']) {
  test('Worker 故障后释放线程并在主线程继续识别 ' + failure, async () => {
    let stopped = 0
    class Worker {
      postMessage() {
        if (failure === 'import') this.onmessage({ data: { raw: '', error: 'importScripts failed' } })
      }
      terminate() { ++stopped }
    }
    const h = scanner({ worker: Worker, decode: () => ({ data: payload }) })
    const result = h.c.scanPairLive()
    await h.tick(3500)
    assert.equal(stopped, 1)
    assert.equal(await result, payload)
    assert.equal(h.timers.size, 0)
  })
}

test('取消后重新打开，旧检测结果不能关闭新扫码或导入旧地址', async () => {
  let finish
  const h = scanner({ detect: () => new Promise(resolve => { finish = resolve }) })
  const first = h.c.scanPairLive()
  await h.tick(0)
  const old = finish
  h.c.closeLiveScan()
  assert.equal(await first, '')
  assert.equal(h.timers.size, 0)
  const second = h.c.scanPairLive()
  await h.tick(0)
  old([{ rawValue: 'stale' }])
  await h.tick(0)
  assert.equal(h.tracks[1].stops, 0)
  finish([{ rawValue: payload }])
  assert.equal(await second, payload)
  assert.deepEqual(h.tracks.map(track => track.stops), [1, 1])
  assert.equal(h.timers.size, 0)
})

test('在扫码窗口切换相册时先关闭摄像头，不提示已取消扫码', async () => {
  const h = scanner({ decode: () => null })
  const result = h.c.scanPair('CAMERA')
  await h.tick(0)
  h.buttons['scan-live-gallery']()
  await result
  assert.deepEqual(h.actions, [['PHOTOS', null], 'scan.noPhoto'])
  assert.equal(h.tracks[0].stops, 1)
  assert.equal(h.timers.size, 0)
})

test('摄像头启动中取消，迟到的流立即停止且不会占用新窗口', async () => {
  let ready, stops = 0
  const h = scanner({ camera: () => new Promise(resolve => { ready = resolve }) })
  const first = h.c.scanPairLive()
  await h.tick(0)
  const old = ready
  h.c.closeLiveScan()
  assert.equal(await first, '')
  const second = h.c.scanPairLive()
  await h.tick(0)
  old({ getTracks: () => [{ stop() { stops++ } }] })
  await h.tick(0)
  assert.equal(h.video.srcObject, null)
  assert.equal(stops, 1)
  h.c.closeLiveScan()
  assert.equal(await second, '')
  assert.equal(h.timers.size, 0)
})

test('预览播放失败时释放摄像头，下一次可以重新扫码', async () => {
  const h = scanner({ decode: () => ({ data: payload }) })
  h.video.play = async () => { throw Error('preview unavailable') }
  await assert.rejects(h.c.scanPairLive(), /preview unavailable/)
  assert.equal(h.video.srcObject, null)
  h.video.play = async () => {}
  assert.equal(await h.c.scanPairLive(), payload)
  assert.deepEqual(h.tracks.map(track => track.stops), [1, 1])
  assert.equal(h.timers.size, 0)
})
