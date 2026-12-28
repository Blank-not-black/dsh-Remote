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
const gateway = fs.readFileSync(path.join(ROOT, 'gateway.js'), 'utf8')

function announcementRuntime(storage = new Map(), session = new Map()) {
  const source = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)))
  const seen = storage, hidden = new Set(['modal-announcement', 'modal-app-version-warning'])
  const runtime = {
    state: { localVersion: '0.8.0-rc.2', announcement: null, announcementItems: [] },
    window: { DshWorkflow: { isMounted: () => true } },
    payload: { items: [] }, opens: 0, requests: 0, duringFetch: null,
    storage, session, localWriteFails: false, sessionWriteFails: false,
    URL, AbortSignal,
    LS: { get: (key, fallback) => seen.get(key) ?? fallback, set: (key, value) => { if (!runtime.localWriteFails) seen.set(key, value) }, del: key => seen.delete(key) },
    sessionStorage: { getItem: key => session.get(key) ?? null, setItem: (key, value) => { if (runtime.sessionWriteFails) throw Error('quota'); session.set(key, value) }, removeItem: key => session.delete(key) },
    $: id => id === 'first-pair' ? { hidden: !runtime.pairing } : ({ classList: { add: () => hidden.add(id), remove: () => { hidden.delete(id); if (id === 'modal-announcement') runtime.opens++ } } }),
    updateBase: () => 'https://gateway.example',
    isAppVersionWarningOpen: () => !hidden.has('modal-app-version-warning'),
    renderAnnouncementBoard: () => {},
    renderAnnouncementModal: () => { runtime.state.announcement = runtime.state.announcementItems[0] },
    fetch: async () => {
      runtime.requests++
      runtime.duringFetch?.()
      return { ok: true, text: async () => JSON.stringify(runtime.payload) }
    }
  }
  vm.createContext(runtime)
  vm.runInContext([
    source("const ANNOUNCEMENTS_KEY =", 'function announcementBoardItems()'),
    source('function announcementVersionMatch(', 'function renderAnnouncementPoll('),
    source('function openAnnouncementModal(', 'function showAnnouncementAt('),
    source('function closeAnnouncement(', '\nfunction checkAnnouncements()')
  ].join('\n'), runtime)
  runtime.warning = visible => visible ? hidden.delete('modal-app-version-warning') : hidden.add('modal-app-version-warning')
  return runtime
}

test('新界面也自动弹出未读公告，已打开和确认已读后轮询均不重复弹出', async () => {
  const ui = announcementRuntime()
  ui.payload.items = [{ id: 'new', title: '新公告', content: '正文', publishedAt: '2026-01-01T00:00:00Z' }]
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.opens, 1)
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.opens, 1)
  ui.closeAnnouncement(true)
  assert.equal(await ui.fetchAnnouncements(), false)
  ui.payload.items.push({ id: 'newer', title: '更新公告', content: '正文', publishedAt: '2026-01-02T00:00:00Z' })
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.opens, 2)
  assert.equal(ui.state.announcement.id, 'newer')
  assert.equal(ui.state.announcementItems.length, 1)
})

test('公告存储写入失败时保留历史、已读和投票，刷新后仍不会重复弹出', async () => {
  const ui = announcementRuntime()
  ui.localWriteFails = true
  ui.payload.items = [{ id: 'new', title: '公告', content: '正文' }]
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.readAnnouncementHistory()[0]?.id, 'new')
  ui.storeAnnouncementVote('new', 'poll', 'option')
  ui.closeAnnouncement(true)
  assert.ok(ui.readSeenAnnouncements().new)
  assert.ok(ui.readAnnouncementVotes()[ui.announcementVoteKey('new', 'poll')])
  assert.equal(await ui.fetchAnnouncements(), false)

  const reload = announcementRuntime(ui.storage, ui.session)
  reload.localWriteFails = true
  reload.payload = ui.payload
  assert.equal(await reload.fetchAnnouncements(), false)
  assert.equal(reload.readAnnouncementHistory()[0]?.id, 'new')
  assert.ok(reload.readAnnouncementVotes()[reload.announcementVoteKey('new', 'poll')])
  reload.payload.items.push({ id: 'next', title: '另一条新公告', content: '正文' })
  assert.equal(await reload.fetchAnnouncements(), true)
  assert.equal(reload.state.announcement.id, 'next')
})

test('两种存储均不可写时当前页面仍保留已读；恢复存储后迁回并允许明确重置', async () => {
  const ui = announcementRuntime()
  ui.localWriteFails = ui.sessionWriteFails = true
  ui.payload.items = [{ id: 'new', title: '公告', content: '正文' }]
  await ui.fetchAnnouncements()
  ui.closeAnnouncement(true)
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.readAnnouncementHistory()[0]?.id, 'new')
  ui.localWriteFails = false
  ui.markAnnouncementSeen('new')
  assert.ok(JSON.parse(ui.storage.get('seenAnnouncementsV1')).new)
  ui.resetAnnouncementStorage()
  assert.equal(ui.readSeenAnnouncements().new, undefined)
  assert.equal(ui.readAnnouncementHistory().length, 0)
  assert.equal(await ui.fetchAnnouncements(), true)
})

test('存储正常时读取其他页面更新的已读标记', async () => {
  const ui = announcementRuntime()
  ui.payload.items = [{ id: 'new', title: '公告', content: '正文' }]
  await ui.fetchAnnouncements()
  ui.closeAnnouncement(false)
  ui.storage.set('seenAnnouncementsV1', JSON.stringify({ new: Date.now() }))
  assert.equal(await ui.fetchAnnouncements(), false)
})

test('稍后再看仅延后本次页面的当前公告，保留未读；新公告和强制公告仍提醒', async () => {
  const ui = announcementRuntime()
  ui.payload.items = [{id:'deferred',title:'旧公告',content:'正文'}]
  assert.equal(await ui.fetchAnnouncements(),true)
  ui.closeAnnouncement(false)
  assert.equal(await ui.fetchAnnouncements(),false)
  assert.equal(ui.readSeenAnnouncements().deferred,undefined)
  assert.equal(ui.readAnnouncementHistory()[0].id,'deferred')
  ui.payload.items.push({id:'new',title:'新公告',content:'正文'})
  assert.equal(await ui.fetchAnnouncements(),true)
  assert.equal(ui.state.announcementItems.length,1)
  ui.closeAnnouncement(false)
  ui.payload.items[0].force=true
  assert.equal(await ui.fetchAnnouncements(),true)
  assert.equal(ui.state.announcement.id,'deferred')
  ui.closeAnnouncement(true)
  const reload=announcementRuntime(ui.storage,ui.session);reload.payload=ui.payload
  assert.equal(await reload.fetchAnnouncements(),true,'unread deferred normal announcement returns on a new page')
})

test('延后公告按主机隔离，明确清理后可再次提醒', async () => {
  const ui=announcementRuntime();ui.payload.items=[{id:'same',title:'公告',content:'正文'}]
  await ui.fetchAnnouncements();ui.closeAnnouncement(false)
  ui.updateBase=()=> 'https://other.example'
  assert.equal(await ui.fetchAnnouncements(),true)
  ui.closeAnnouncement(false);ui.resetAnnouncementStorage()
  assert.equal(await ui.fetchAnnouncements(),true)
})

test('持久存储恢复后移除会话副本，跨页面更新仍生效', () => {
  const ui = announcementRuntime()
  ui.localWriteFails = true
  ui.markAnnouncementSeen('first')
  assert.ok(ui.session.has('seenAnnouncementsV1'))
  ui.localWriteFails = false
  ui.markAnnouncementSeen('second')
  assert.equal(ui.session.has('seenAnnouncementsV1'), false)
  assert.ok(JSON.parse(ui.storage.get('seenAnnouncementsV1')).first)
  ui.storage.set('seenAnnouncementsV1', JSON.stringify({ third: Date.now() }))
  assert.ok(ui.readSeenAnnouncements().third)
  assert.equal(ui.readSeenAnnouncements().first, undefined)
})

test('版本提醒先显示时延后公告，包括拉取过程中出现提醒的情况', async () => {
  const ui = announcementRuntime()
  ui.payload.items = [{ id: 'new', title: '新公告', content: '正文' }]
  ui.warning(true)
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.requests, 0)
  ui.warning(false)
  ui.duringFetch = () => ui.warning(true)
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.opens, 0)
  ui.duringFetch = null
  ui.warning(false)
  assert.equal(await ui.fetchAnnouncements(), true)
})

test('远程数据不能指定本机设置，拉取期间出现本机更新公告时仍保留远程未读', async () => {
  const ui = announcementRuntime()
  ui.payload.items = [{ id:'float', title:'活动', content:'内容', feature:'float', enable:'setFloatingShortcut', force:true }]
  ui.duringFetch = () => { ui.state.featureNotice = { open: true } }
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.opens, 0)
  assert.equal(ui.readSeenAnnouncements().float, undefined)
  assert.equal(ui.readAnnouncementHistory()[0].feature, undefined)
  ui.duringFetch = null
  ui.state.featureNotice.open = false
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.state.announcement.enable, undefined)
})

test('强制公告优先于本机功能介绍，本机介绍优先于普通公告且不代为已读', async () => {
  const ui = announcementRuntime()
  let offers = 0
  ui.state.featureNotice = { offer: () => ++offers === 1 }
  ui.payload.items = [{ id:'a', title:'公告', content:'内容', force:true }]
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(offers, 0)
  ui.closeAnnouncement(true)
  ui.payload.items = [{ id:'b', title:'消息', content:'内容' }]
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(offers, 1)
  assert.equal(ui.state.announcement, null)
  assert.equal(ui.readSeenAnnouncements().b, undefined)
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.state.announcement.id, 'b')
})

test('投票公告提供选项、本地去重、历史入口和结构化提交', () => {
  assert.match(html, /id="overview-announcement-list"/)
  assert.match(html, /id="overview-announcement-history"/)
  assert.doesNotMatch(html, /id="overview-more"/)
  assert.doesNotMatch(html, /id="overview-announcement-board"[^>]*\bhidden\b/)
  assert.ok(html.indexOf('class="overview-pulse-card"') < html.indexOf('id="overview-announcement-board"'))
  assert.match(html, /id="announcement-poll"/)
  assert.match(html, /id="announcement-poll-options"/)
  assert.match(html, /id="announcement-poll-submit"/)
  assert.match(app, /ANNOUNCEMENT_VOTES_KEY/)
  assert.match(app, /function renderAnnouncementBoard\(/)
  assert.match(app, /filter\(item => !seen\[item\.id\]\)/)
  assert.match(app, /slice\(0, 1\)/)
  assert.match(app, /class="overview-empty"/)
  assert.match(app, /overview\.communityEmpty/)
  assert.match(app, /state\.announcements\s*=\s*normalized/)
  assert.match(app, /data-home-announcement=/)
  assert.match(app, /normalizeAnnouncementPoll/)
  assert.match(app, /data-announcement-poll=/)
  assert.match(app, /announcementId: item\.id/)
  assert.match(gateway, /function validatePollVote/)
  assert.match(gateway, /poll option not found/)
})

test('主页公告空状态常驻，设置页无漂浮右箭头且刷新图标居中', () => {
  assert.match(html, /'overview\.communityEmpty': '暂无未读公告'/)
  const settingsHome = html.match(/<div id="settings-home">([\s\S]*?)<div id="settings-page-general"/)?.[1] || ''
  assert.doesNotMatch(settingsHome, /class="sc-arrow"/)
  assert.match(styles, /\.overview-refresh\s*\{[^}]*display:\s*grid;[^}]*place-items:\s*center;/)
})

test('公告以前台 30 秒轮询中央源，恢复可见或联网时立即补查', () => {
  assert.match(app, /ANNOUNCEMENTS_POLL_MS\s*=\s*30\s*\*\s*1000/)
  assert.match(app, /announcementCheckPromise/)
  assert.match(app, /setInterval\(\(\)\s*=>/)
  assert.match(app, /visibilitychange/)
  assert.match(app, /window\.addEventListener\('online'/)
  assert.match(app, /startAnnouncementPolling\(\)/)
  assert.match(gateway, /DEFAULT_ANNOUNCEMENTS_URL/)
  assert.match(gateway, /x-dsh-announcements-source/)
})

test('多条未读公告在同一窗口分页浏览，确认一次全部标为已读', () => {
  assert.match(html, /id="announcement-pagination"/)
  assert.match(html, /id="announcement-prev"/)
  assert.match(html, /id="announcement-next"/)
  assert.match(html, /id="announcement-page"/)
  assert.match(app, /function openAnnouncementModal\(items, index = 0\)/)
  assert.match(app, /openAnnouncementModal\(items\)/)
  assert.match(app, /function showAnnouncementAt\(index\)/)
  assert.match(app, /markAnnouncementsSeen\(state\.announcementItems\)/)
  assert.match(app, /announcementIndex - 1/)
  assert.match(app, /announcementIndex \+ 1/)
  assert.match(styles, /\.announcement-pagination\s*\{/)
})

test('反馈仅在服务器确认成功后显示明确确认', () => {
  assert.match(html, /id="modal-feedback-success"/)
  assert.match(html, /id="feedback-success-confirm"/)
  assert.match(html, /data-i18n="feedback\.successBody"/)
  assert.match(app, /if \(res\.ok && json\.ok\) \{ closeFeedbackModal\(\); openFeedbackSuccess\(\)/)
  assert.match(app, /feedback-success-confirm'\)\.addEventListener\('click', closeFeedbackSuccess\)/)
  assert.match(app, /e\.target === \$\('modal-feedback-success'\)/)
})

test('ordinary announcements remain unread during notification review and forced ones still appear', async () => {
  const ui = announcementRuntime()
  ui.state.history = { fromNotification: true }
  ui.payload.items = [{ id:'later', title:'稍后看', content:'正文' }]
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.opens, 0)
  ui.payload.items.push({ id:'urgent', title:'立即看', content:'正文', force:true })
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.state.announcement.id, 'urgent')
  ui.closeAnnouncement(true)
  ui.state.history = {}
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.state.announcement.id, 'later')
})

test('配对期间普通公告保留未读，配对完成后仍可提醒，强制公告不受影响', async () => {
  const ui = announcementRuntime()
  ui.payload.items = [{ id: 'regular', title: '公告', content: '正文' }]
  ui.duringFetch = () => { ui.pairing = true }
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.opens, 0)
  assert.equal(ui.readSeenAnnouncements().regular, undefined)
  assert.equal(ui.readAnnouncementHistory()[0].id, 'regular')
  ui.payload.items.push({ id: 'urgent', title: '紧急', content: '正文', force: true })
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.deepEqual(Array.from(ui.state.announcementItems, item => item.id), ['urgent'])
  ui.closeAnnouncement(true)
  ui.duringFetch = null
  ui.pairing = false
  ui.state.pairNoticeUntil = Date.now() + 15000
  assert.equal(await ui.fetchAnnouncements(), false)
  assert.equal(ui.readSeenAnnouncements().regular, undefined)
  ui.payload.items.push({ id: 'urgent-after', title: '紧急更新', content: '正文', force: true })
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.deepEqual(Array.from(ui.state.announcementItems, item => item.id), ['urgent-after'])
  ui.closeAnnouncement(true)
  ui.state.pairNoticeUntil = Date.now() - 1
  assert.equal(await ui.fetchAnnouncements(), true)
  assert.equal(ui.state.announcement.id, 'regular')
})
