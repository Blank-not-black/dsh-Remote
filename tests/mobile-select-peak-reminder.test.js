'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8')
const styles = fs.readFileSync(path.join(ROOT, 'public', 'styles.css'), 'utf8')
const peakService = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'dshremote', 'app', 'PeakReminderService.java'), 'utf8')

test('手机单选保留真实表单控件，浏览器和兼容菜单使用同一套皮肤颜色', () => {
  assert.doesNotMatch(html + app + styles, /custom-select-(sheet|trigger|backdrop|native)/)
  assert.match(html, /<dialog id="custom-select-menu"/)
  assert.match(styles, /select::picker\(select\)\s*\{\s*appearance:base-select/)
  assert.match(styles, /select option\[data-path\]::after/)
  assert.match(styles, /prefers-reduced-motion:no-preference/)
  assert.match(app, /if \(customSelectCurrent\) \{ closeCustomSelect\(\); return \}/)
  for (const [, attrs] of html.matchAll(/<select\s+([^>]+)>/g)) {
    const id = /id="([^"]+)"/.exec(attrs)?.[1]
    assert.ok(/aria-label=|data-i18n-aria=/.test(attrs) || html.includes('for="' + id + '"'), id)
  }
})

function pickerFixture(native) {
  const events = {}, calls = []
  class Element {
    constructor() { this.style = {}; this.dataset = {}; this.children = []; this.listeners = {} }
    setAttribute(key, value) { this[key] = value }
    removeAttribute(key) { delete this[key] }
    getAttribute(key) { return this[key] }
    addEventListener(type, fn) { this.listeners[type] = fn }
    append(item) { this.children.push(item) }
    replaceChildren() { this.children = [] }
    get childElementCount() { return this.children.length }
    matches(selector) { return selector === ':disabled' && this.disabled }
    querySelector() { return null }
    querySelectorAll() { return this.children.filter(item => !item.disabled) }
    getBoundingClientRect() { return {left:205,right:310,top:580,bottom:628,width:105,height:48} }
    getClientRects() { return this.isConnected ? [{}] : [] }
    focus() { document.activeElement = this }
    showModal() { this.open = true }
    close() { this.open = false }
  }
  const menu = new Element(), document = {
    documentElement:{classList:{add:key=>calls.push(key)}}, body:{}, createElement:()=>new Element(),
    addEventListener:(type,fn)=>{events[type]=fn}, removeEventListener(){},
  }
  menu.offsetHeight = menu.scrollHeight = 154
  const CSS = {supports:()=>native}
  const context = {document, CSS, window:{CSS,addEventListener(){},removeEventListener(){}}, $:()=>menu, t:k=>k,
    innerWidth:320, innerHeight:660, Event, MutationObserver:class { observe() {} disconnect() {} }}
  const start = app.indexOf('let customSelectCurrent'), end = app.indexOf('/* ---------------- 反馈', start)
  assert.ok(start >= 0 && end > start)
  vm.runInNewContext(app.slice(start,end) + '\ninitCustomSelects()', context)
  // Mounted after startup, with no id, inside a form. Duplicate values must keep distinct indices.
  const select = Object.assign(new Element(), {tagName:'SELECT', size:0,isConnected:true,selectedIndex:0,
    dispatchEvent(event){calls.push([event.type,event.bubbles])}})
  select.options = ['alpha','disabled','alpha'].map((value,index)=>Object.assign(new Element(),{
    value,index,label:'工作区 '+index,selected:index===0,disabled:index===1,closest:s=>s==='select'?select:null,
    textContent:'项目 — /work/'+index,
  }))
  const fire = (type, key) => {
    const event = {target:select,button:0,key,preventDefault(){this.prevented=true},stopPropagation(){}}
    events[type]?.(event)
    return !!event.prevented
  }
  return {select,menu,fire,calls,document,context}
}

test('支持 base-select 的浏览器不拦截原生选项和表单事件', () => {
  const {select,menu,fire,calls,context} = pickerFixture(true)
  assert.equal(fire('click'),false)
  assert.deepEqual(calls,['native-select-picker'])
  assert.ok(!menu.open)
  context.enhanceCustomSelect(select)
  assert.equal(select.options[0].textContent,'项目')
  assert.equal(select.options[0].dataset.path,'/work/0')
  assert.equal(select.options[0]['aria-label'],'项目 — /work/0')
})

test('旧 WebView 动态单选在字段上方展开，跳过禁用项，精确派发一次输入和变更', () => {
  const {select,menu,fire,calls,document} = pickerFixture(false)
  assert.ok(fire('mousedown') && fire('click') && menu.open)
  assert.ok(parseFloat(menu.style.top)+menu.offsetHeight < 580)
  assert.equal(parseFloat(menu.style.left)+parseFloat(menu.style.width),select.getBoundingClientRect().right)
  assert.equal(document.activeElement,menu.children[0])
  assert.ok(fire('keydown','ArrowDown'))
  assert.equal(document.activeElement,menu.children[2])
  menu.children[2].listeners.click()
  assert.equal(select.selectedIndex,2)
  assert.equal(menu.open,false)
  assert.equal(document.activeElement,select)
  assert.deepEqual(calls,[['input',true],['change',true]])
})

test('取消、重复选择与过期选项不改表单，多选和列表不接管', () => {
  const {select,menu,fire,calls} = pickerFixture(false)
  select.multiple=true; assert.equal(fire('click'),false)
  select.multiple=false; select.size=4; assert.equal(fire('click'),false)
  select.size=1; fire('keydown','Enter')
  assert.equal(menu.open,true)
  fire('keydown','Escape'); assert.equal(menu.open,false)
  fire('click'); menu.children[0].listeners.click()
  fire('click'); select.isConnected=false; menu.children[2].listeners.click()
  assert.equal(select.selectedIndex,0)
  assert.deepEqual(calls,[])
})

test('Android 峰谷通知只接收费用插件时间表，保留手机开关并清理旧固定通知', () => {
  assert.match(html, /dsh-cost-meter/)
  assert.match(html, /id="opt-peak-remind"/)
  assert.match(app, /insights\/peak-reminders/)
  assert.doesNotMatch(app, /schedulePeakReminders|startPeakReminder\(/)
  assert.match(app, /LEGACY_PEAK_NOTIFICATION_IDS = \[8801, 8802, 8803, 8804\]/)
  assert.match(peakService, /insights\/peak-reminders/)
  assert.match(peakService, /PeakReminderPolicy.isDue/)
  assert.doesNotMatch(peakService, /SLOTS|Calendar|9:00-12:00/)
  const activity = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/dshremote/app/MainActivity.java'), 'utf8')
  assert.match(activity, /public void onStart\(\)[\s\S]*PeakReminderService.restoreIfEnabled/)
  assert.match(activity, /savePeakReminderConfig/)
})

test('升级迁移保留关闭状态并取消旧固定通知，不发送硬编码时段', async () => {
  for (const bridge of [true, false]) {
    const calls = []
    const source = app.slice(app.indexOf('const LEGACY_PEAK_NOTIFICATION_IDS'), app.indexOf('/* ---------------- 模型设置'))
    const context = vm.createContext({
      CAP: { isNativePlatform: () => true, Plugins: { LocalNotifications: { cancel: async value => calls.push(['cancel', value.notifications.map(row => row.id)]) } } },
      LS: { get: () => '0', set() {} }, $:()=>({checked:false}),
      bgBridge: () => bridge ? { stopPeakReminder: () => { calls.push(['stop']); return true } } : null,
      console,
    })
    await vm.runInContext(source + '\nrestorePeakReminders()', context)
    assert.equal(JSON.stringify(calls), JSON.stringify([
      ['cancel', [8801, 8802, 8803, 8804]],
    ]))
  }
})
