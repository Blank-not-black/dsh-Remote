'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8')

function between(start, end) {
  const from = app.indexOf(start)
  const to = app.indexOf(end, from)
  assert.notEqual(from, -1, `missing ${start}`)
  assert.notEqual(to, -1, `missing ${end}`)
  return app.slice(from, to)
}

const source = between('let jsqrLoading = null', '/** 拍照/相册得到的 dataUrl')

function sandbox(buildId = 'a'.repeat(64)) {
  const created = []
  const appended = []
  const context = {
    window: {},
    t: key => key,
    setTimeout,
    clearTimeout,
    document: {
      head: { appendChild: node => appended.push(node) },
      querySelector: selector => selector === 'meta[name="dsh-remote-build"]' && buildId ? { content: buildId } : null,
      createElement: tag => {
        const node = {
          tag,
          remove() { this.removed = true }
        }
        created.push(node)
        return node
      }
    }
  }
  vm.createContext(context)
  vm.runInContext(`${source}\nthis.ensureJsQR = ensureJsQR`, context)
  return { context, created, appended }
}

test('jsQR 懒加载沿用页面构建戳，加载失败后可重试', async () => {
  const { context, created, appended } = sandbox()
  const first = context.ensureJsQR()
  assert.equal(appended.length, 1, '只应插入一个 script 标签')
  assert.equal(created[0].src, 'jsqr.min.js?dsr-build=' + 'a'.repeat(64))
  const failed = assert.rejects(first, /decodeUnsupported/)
  created[0].onload() // 脚本执行完却没有挂上 window.jsQR
  await failed
  assert.equal(created[0].removed, true, '失败的 script 应被移除')

  const second = context.ensureJsQR()
  assert.equal(appended.length, 2, '失败后应允许重新加载，而不是永久缓存 undefined')
  context.window.jsQR = code => code
  created[1].onload()
  assert.equal(await second, context.window.jsQR)
})

test('没有构建戳时 jsQR 使用不带查询串的地址', async () => {
  const { context, created } = sandbox('')
  const pending = context.ensureJsQR()
  assert.equal(created.length, 1)
  context.window.jsQR = code => code
  created[0].onload()
  await pending
  assert.equal(created[0].src, 'jsqr.min.js')
})
