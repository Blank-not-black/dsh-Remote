'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'motion.js'), 'utf8')

function environment({ portrait = false, tablet = false, animationName = 'none' } = {}) {
  const calls = { fromTo: 0, to: 0, set: 0, killTweens: 0 }
  const gsap = {
    killTweensOf() { calls.killTweens++ },
    set() { calls.set++ },
    to() { calls.to++ },
    fromTo() { calls.fromTo++; return [] },
    globalTimeline: { getChildren: () => [] },
  }
  const classList = { contains: name => portrait && name === 'phone-portrait' || tablet && name === 'pad', toggle() {} }
  let onReduce
  const window = {
    gsap,
    getComputedStyle: () => ({ animationName }),
    performance: { now: () => 1000 },
    matchMedia: query => ({
      matches: portrait && query.includes('orientation'),
      addEventListener(type, listener) { if (query.includes('reduced-motion')) onReduce = listener },
    }),
    requestAnimationFrame: callback => callback(),
    cancelAnimationFrame() {},
  }
  const document = {
    body: { classList },
    documentElement: { classList },
    querySelectorAll: () => [],
    addEventListener() {},
  }
  class MutationObserverStub {
    observe() {}
    disconnect() {}
    takeRecords() { return [] }
  }
  const context = { window, document, performance: window.performance, setTimeout, clearTimeout, MutationObserver: MutationObserverStub }
  vm.createContext(context)
  vm.runInContext(source, context)
  return { calls, motion: window.DshMotion, window, document, reduce: () => onReduce({ matches: true }) }
}

test('Android 首屏直接填充列表，加载完成后的页面切换仍有动效', () => {
  const { calls, motion, window, document } = environment()
  window.Capacitor = { isNativePlatform: () => true }
  document.readyState = 'interactive'
  const view = { ...row(1), children: [row(2)] }
  let renders = 0
  motion.view(view)
  motion.relayout(view, '.entry', () => { renders++ })
  motion.list(view, '.entry')
  motion.activate(view)
  assert.equal(renders, 1)
  assert.equal(calls.fromTo, 0)
  assert.equal(calls.set, 0)
  document.readyState = 'complete'
  motion.view(view)
  assert.equal(calls.fromTo, 1)
})

test('竖屏 CSS 入场弹层不会叠加第二段 GSAP 位移', () => {
  const { motion, calls } = environment({ portrait: true, animationName: 'phone-sheet-up' })
  const card = { classList: { contains: () => false } }
  motion.overlay({ querySelector: () => card })
  assert.equal(calls.killTweens, 0)
  assert.equal(calls.set, 0)
  assert.equal(calls.fromTo, 0)
})

test('平板换页沿导航栏方向移动，返回常驻列表和减少动效时保持静止', () => {
  const { motion, reduce } = environment({ tablet: true })
  const starts = []
  const page = id => ({ id, classList: { contains: () => false },
    querySelector: () => ({ animate: frames => { starts.push(frames[0].translate); return { cancel() {} } } }) })
  for (const id of ['view-home','view-files','view-home','view-session','view-home']) motion.navigate(page(id))
  assert.deepEqual(starts,['0 12px','0 -12px','12px 0'])
  reduce()
  motion.navigate(page('view-settings'))
  assert.equal(starts.length,3)
})

test('竖屏换页只移动内容，重复刷新不重播，反向返回和减少动态效果会取消上一段', () => {
  const { motion, reduce } = environment({ portrait: true })
  const starts = []
  let cancelled = 0
  const page = (id, first = false) => ({
    id, classList: { contains: key => key === 'first-connection' && first },
    querySelector: () => ({
      animate(frames) {
        starts.push(frames[0].translate)
        return { cancel() { cancelled++ } }
      },
    }),
  })
  motion.navigate(page('view-home'))
  motion.navigate(page('view-files'))
  motion.navigate(page('view-files'))
  motion.navigate(page('view-home'))
  assert.deepEqual(starts, ['14px 0', '-14px 0'])
  assert.equal(cancelled, 1)
  motion.navigate(page('view-session'))
  motion.navigate(page('view-home', true))
  assert.equal(starts.length, 3)
  motion.navigate(page('view-devices'))
  reduce()
  assert.equal(cancelled, 4)
  motion.navigate(page('view-settings'))
  assert.equal(starts.length, 4)
})

function row(id) {
  return {
    dataset: { motionKey: id },
    style: {},
    textContent: id,
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  }
}

test('手机首次配对入口保持全对比度，普通页面仍使用进入动效', () => {
  const { motion, calls } = environment()
  motion.view({ classList: { contains: key => key === 'first-connection' }, children: [{ ...row(1), id: 'first-pair' }] })
  assert.equal(calls.fromTo, 0)
  motion.view({ ...row(2), children: [row(3)] })
  assert.equal(calls.fromTo, 1)
})

test('工作区挂载前的首页不留半透明和偏移，稍后插入的主机切换条与列表保持一致', () => {
  const { motion, calls } = environment()
  const home = { ...row(1), id: 'view-home', children: [row(2), { ...row(3), hidden: true, id: 'host-switch' }, row(4)] }
  motion.view(home)
  assert.equal(calls.fromTo, 0)
  assert.ok(calls.set > 0)
})

test('冷渲染超过 60 行时 relayout 不再为每一行建动画', () => {
  const { calls, motion } = environment()
  let nodes = []
  const container = { querySelectorAll: () => nodes, dataset: {} }

  motion.relayout(container, '.row', () => {
    nodes = Array.from({ length: 2000 }, (_, index) => row('r' + index))
  })

  assert.equal(nodes.length, 2000)
  assert.equal(calls.fromTo, 0, '2000 行不应创建进入动画')
  assert.equal(calls.set, 0, '不应为 2000 行写入 GSAP 位移')
})

test('61 行超过上限同样跳过动画，60 行以内仍然动画', () => {
  const { calls, motion } = environment()
  let nodes = []
  const container = { querySelectorAll: () => nodes, dataset: {} }

  motion.relayout(container, '.row', () => {
    nodes = Array.from({ length: 61 }, (_, index) => row('r' + index))
  })
  assert.equal(calls.fromTo, 0)

  let small = []
  const smallContainer = { querySelectorAll: () => small, dataset: {} }
  motion.relayout(smallContainer, '.row', () => {
    small = Array.from({ length: 60 }, (_, index) => row('s' + index))
  })
  assert.equal(calls.fromTo, 1, '60 行以内保留进入动画')
})
