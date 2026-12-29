'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), crypto = require('node:crypto')
const source = fs.readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8')
function fixture({ bytes = 'abcdef', probe, upload, confirm = () => true } = {}) {
  const file = new Blob([bytes]); file.name = '测试 文件.txt'
  const calls = [], notices = []; let valid = true
  const up = { session: 'ui-upload', path: '/fixture', name: file.name, size: file.size, offset: 0, file }
  class XHR {
    constructor() { this.upload = {}; this.headers = new Headers() }
    open(_, url) { this.params = Object.fromEntries(new URL(url).searchParams) }
    setRequestHeader(name, value) { this.headers.set(name, value) }
    abort() { this.onabort?.() }
    send(blob) {
      calls.push(this.params)
      Promise.resolve(upload?.(this.params, blob, calls.length, this.headers) || { status: 201, json: { sha256: this.params.sha256 } })
        .then(r => { this.status = r.status; this.responseText = JSON.stringify(r.json); this.onload() })
    }
  }
  const context = vm.createContext({ Blob, Uint8Array, XMLHttpRequest: XHR, Date, Error, AbortController, AbortSignal, setTimeout, clearTimeout,
    window: { DshNetwork: require('../public/network.js') }, CAP: null, CLIENT_ID: '',
    groupDrawerDirectory: null, state: { token: 'fixture', fs: { upload: up } }, captureConnection: () => ({ valid: () => valid }),
    fetch: async () => ({ status: 200, ok: true, json: async () => probe ? probe() : { ok: true, partialSize: 0 } }),
    fsApiUrl: (_, p) => 'http://fixture/?' + new URLSearchParams(p), fsHeaders: () => ({}),
    confirm, t: k => k, toast: (...args) => notices.push(args), setFsButtons() {}, showFsProgress() {}, hideFsProgress() {}, setFsProgressText() {}, loadFs() {}, fsAuthError() {},
  })
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '../public/sha256.js'), 'utf8'), context)
  vm.runInContext(source.slice(source.indexOf('async function cancelFsUpload()'), source.indexOf('\nfunction fsUp()')), context)
  context.setTimeout = fn => setTimeout(fn, 1)
  return { context, up, calls, notices, run: () => context.runFsUpload(up), invalidate: () => { valid = false; context.state.fs.upload = null } }
}
test('manual verified route changes preserve an upload once and never restore cancelled transfers',()=>{
  const a={url:'http://a',token:'one',pairing:{id:'peer'}},b={...a,url:'https://b'}
  for(const [target,cancelled,keep] of [[b,false,true],[b,true,false],[{...b,token:'two'},false,false],[{...b,pairing:{id:'other'}},false,false]]){
    const upload={file:{},cancelled},state={fs:{upload},servers:[a,target],server:a.url,token:a.token}
    let restored
    const c={state,LS:{del(){}},pairedGuard:{},serverToken:s=>s.token,clearFsServerView(){upload.cancelled=true;state.fs.upload=null},restoreRoutedUpload:u=>{restored=u}}
    vm.runInNewContext(source.slice(source.indexOf('function resetFsForServer('),source.indexOf('const FS_PREVIEW_EXTENSIONS')),c)
    const restore=c.resetFsForServer(target)
    state.server=target.url;state.token=target.token
    restore?.()
    assert.equal(restored===upload,keep)
  }
})
test('same-host handoff detaches old XHR and checks for an uncertain final commit before writing', async () => {
  const h = fixture({probe:()=>({ok:true,partialSize:0,partExists:false,targetExists:true,targetSize:6})})
  vm.runInContext(source.slice(source.indexOf('function restoreRoutedUpload('), source.indexOf('function pauseFsUpload(')), h.context)
  const old={...h.up,finishAttempted:true,xhr:{},cancelled:true}
  h.context.restoreRoutedUpload(old)
  const next=h.context.state.fs.upload
  assert.equal(next.paused,true)
  assert.equal(next.file,old.file)
  assert.equal(next.session,old.session)
  assert.equal(next.xhr,undefined)
  await h.context.runFsUpload(next)
  assert.equal(h.calls.length,0)
  assert.equal(next.paused,true)
})
test('断线后重新探测偏移、重建哈希，暂停和配额错误不会被重试覆盖', async () => {
  let probes = 0
  const h = fixture({ probe: () => ({ ok:true, partialSize: probes++ ? 2 : 0 }),
    upload: (p, _, n) => n === 1 ? { status:503 } : { status:201, json:{ sha256:p.sha256 } } })
  await h.run()
  assert.deepEqual(h.calls.map(c => c.offset), ['0','2'])
  assert.equal(h.calls[1].sha256, crypto.createHash('sha256').update('abcdef').digest('hex'))
  const quota = fixture({ upload: () => ({ status:429, json:{error:'FILE_QUOTA_EXCEEDED'} }) })
  await quota.run()
  assert.equal(quota.calls.length, 1)
  const pause = fixture({ upload: () => ({ status:502 }) })
  pause.context.setFsProgressText = () => { pause.up.pauseRequested = true }
  await pause.run()
  assert.equal(pause.calls.length, 1)
  assert.equal(pause.up.paused, true)
})
test('上传请求用查询参数传递续传信息，可通过旧网关的跨域预检', async () => {
  const h = fixture({ upload(params, blob, _, headers) {
    assert.equal(params.offset, '0')
    assert.equal(params.size, String(blob.size))
    assert.equal(headers.get('authorization'), 'Bearer fixture')
    assert.deepEqual([...headers.keys()], ['authorization', 'x-dsh-remote-client'])
    return { status: 201, json: { sha256: params.sha256 } }
  } })
  await h.run()
  assert.equal(h.context.state.fs.upload, null)
})

test('空文件收尾时遇到覆盖冲突，只确认一次并带覆盖授权重试', async () => {
  let confirms = 0
  const h = fixture({ bytes: '', confirm: () => ++confirms < 4, upload: p => p.overwrite ? { status: 201, json: {} } : { status: 409, json: { error: 'conflict' } } })
  await h.run()
  assert.equal(h.calls.length, 2)
  assert.equal(confirms, 1)
  assert.equal(h.calls[1].overwrite, '1')
})
test('续传偏移被服务器纠正后，重新计算实际前缀的哈希', async () => {
  let probes = 0
  const h = fixture({ probe: () => ({ ok: true, partialSize: probes++ ? 3 : 0 }), upload: (p, _, n) => n === 1 ? { status: 409, json: { error: 'offset-mismatch' } } : { status: 201, json: { sha256: p.sha256 } } })
  await h.run()
  assert.equal(h.calls.length, 2)
  assert.equal(h.calls[1].offset, '3')
  assert.equal(h.calls[1].sha256, crypto.createHash('sha256').update('abcdef').digest('hex'))
})
test('等待续传探测时切换主机，迟到结果不能继续上传', async () => {
  let release, started
  const ready = new Promise(r => { started = r })
  const h = fixture({ probe: () => { started(); return new Promise(r => { release = r }) } })
  const pending = h.run(); await ready; h.invalidate(); release({ ok: true, partialSize: 0 }); await pending
  assert.equal(h.calls.length, 0)
})
test('探测响应的偏移越界时保留任务并提示，不能跳过校验提交', async () => {
  const h = fixture({ probe: () => ({ ok: true, partialSize: 7 }) })
  await h.run()
  assert.equal(h.calls.length, 0)
  assert.equal(h.up.active, false)
  assert.equal(h.up.paused, true)
  assert.equal(h.notices.at(-1)[1], 'err')
})
test('探测响应体一直不返回时，有界结束并允许用户继续', async () => {
  const h = fixture({ probe: () => new Promise(() => {}) })
  const network = require('../public/network.js')
  h.context.window.DshNetwork = { profile: network.profile, readWithDeadline: (read, _, signal) => network.readWithDeadline(read, 10, signal) }
  await h.run()
  assert.equal(h.calls.length, 0)
  assert.equal(h.up.active, false)
  assert.equal(h.up.paused, true)
  assert.equal(h.notices.at(-1)[1], 'err')
})
test('探测完成前连续点击继续，只启动一个上传任务', async () => {
  let release, started
  const ready = new Promise(r => { started = r })
  const h = fixture({ probe: () => { started(); return new Promise(r => { release = r }) } })
  const first = h.run(); await ready; await h.run(); release({ ok: true, partialSize: 0 }); await first
  assert.equal(h.calls.length, 1)
})
test('服务器持续返回偏移冲突时有界暂停，不能无限重试', async () => {
  const h = fixture({ upload: () => ({ status: 409, json: { error: 'offset-mismatch' } }) })
  await h.run()
  assert.equal(h.calls.length, 4)
  assert.equal(h.up.paused, true)
  assert.equal(h.up.active, false)
})
test('旧取消请求迟到时不能清空用户新建的上传任务', async () => {
  const h = fixture(); let release
  h.context.fetch = () => new Promise(r => { release = r })
  const pending = h.context.cancelFsUpload()
  const next = { session: 'next-upload' }
  h.context.state.fs.upload = next; release({ ok: true }); await pending
  assert.equal(h.context.state.fs.upload, next)
})

function drawerFixture() {
  const h = fixture()
  const c = h.context
  c.state.fs = { path: null, loaded: false, workspaceId: '', upload: null }
  const nodes = new Map()
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { click() {}, replaceChildren() {}, classList: { contains: () => true } })
    return nodes.get(id)
  }
  const lists = [], reloads = []
  let listing = { entries: [], path: '/actual/empty' }
  Object.assign(c, {
    $, document: { body: { classList: { contains: key => key === 'in-session' } } },
    groupDrawerPreviewRead: null, GROUP_DRAWER_PREVIEW_LIMIT: 6,
    groupDrawerPreviewRow: name => '[' + name + ']', fsIconSvg: () => '', fmtSize: String,
    workspaceById: () => null, workspaceForSession: s => s.workspace, sessionCwd: s => s?.cwd,
    isGroupDrawerPanel: name => name === 'files', uuid: () => 'drawer-upload', activeGatewayHealth: () => null,
    loadFs: path => reloads.push(path),
    fsApiUrl: (route, params) => 'http://fixture' + route + '?' + new URLSearchParams(params),
    fetch: async url => {
      const request = new URL(url)
      if (request.pathname === '/list') {
        lists.push(request.searchParams.get('path'))
        return { ok: !!listing, json: async () => listing }
      }
      return { status: 200, json: async () => ({ ok: true, partialSize: 0 }) }
    }
  })
  const captured = c.captureConnection
  c.captureConnection = () => ({ ...captured(), token: 'fixture' })
  c.state.current = 'one'
  c.state.byId = new Map([['one', { workspace: { workspaceId: 'w1', path: '/project' } }]])
  vm.runInContext(source.slice(source.indexOf('function fsPathMeta('), source.indexOf('function clearFsServerView(')), c)
  vm.runInContext(source.slice(source.indexOf('async function readGroupDrawerPreview('), source.indexOf('function renderGroupDrawerPlugins(')), c)
  const input = $('fs-file-input')
  const pick = () => {
    c.chooseFsUpload(c.groupDrawerDirectory)
    input.files = [h.up.file]
    input.value = h.up.name
    input.onchange()
  }
  return { ...h, $, input, pick, lists, reloads, listing: value => { listing = value } }
}

test('侧栏首次上传使用网关返回的目录，成功只刷新当前预览，不改文件页路径', async () => {
  const h = drawerFixture(), c = h.context
  await c.renderGroupDrawerFiles()
  assert.equal(h.$('group-drawer-files-upload').disabled, false)
  assert.equal(h.$('group-drawer-files-path').textContent, '/actual/empty')
  h.pick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].path, '/actual/empty')
  assert.equal(h.calls[0].sha256, crypto.createHash('sha256').update('abcdef').digest('hex'))
  assert.equal(h.input.value, '')
  assert.deepEqual(h.lists, ['/project', '/project'])
  assert.deepEqual(h.reloads, [])
  assert.equal(c.state.fs.path, null)
})

test('侧栏优先保留工作区内已浏览的子目录，切换会话后不沿用其他工作区路径', async () => {
  const h = drawerFixture(), c = h.context
  Object.assign(c.state.fs, { path: '/project/sub', loaded: true, workspaceId: 'w1' })
  h.listing({ path: '/project/sub', entries: [] })
  await c.renderGroupDrawerFiles()
  h.pick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.calls[0].path, '/project/sub')
  assert.deepEqual(h.reloads, ['/project/sub'])
  c.state.byId.set('one', { cwd: '/other' })
  await c.renderGroupDrawerFiles()
  assert.equal(h.lists.at(-1), '/other')
})

test('侧栏未读到有效目录时禁用上传，重新打开也不能使用上次的路径', async () => {
  const h = drawerFixture(), c = h.context
  await c.renderGroupDrawerFiles()
  for (const data of [null, { entries: [] }, { path: ' ', entries: [] }]) {
    h.listing(data)
    await c.renderGroupDrawerFiles()
    assert.equal(h.$('group-drawer-files-upload').disabled, true)
    assert.equal(c.groupDrawerDirectory, null)
  }
})

test('目录超过预览上限时，刷新后仍能看到新上传的文件', async () => {
  const h = drawerFixture(), c = h.context
  const entries = Array.from({ length: 8 }, (_, i) => ({ name: String(i), type: 'dir' }))
  h.listing({ path: '/project', entries })
  await c.renderGroupDrawerFiles()
  assert.equal(h.$('group-drawer-files-list').innerHTML, '[0][1][2][3][4][5]')
  entries.push({ name: h.up.name, type: 'file' })
  h.pick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.$('group-drawer-files-list').innerHTML, '[0][1][2][3][4][' + h.up.name + ']')
})

test('选文件期间切换主机、面板或工作区，旧选择不得开始上传', async () => {
  for (const change of [h => h.invalidate(), h => h.context.groupDrawerPreviewRead.abort(),
    h => h.context.state.byId.set('one', { cwd: '/elsewhere' })]) {
    const h = drawerFixture(), c = h.context
    await c.renderGroupDrawerFiles()
    c.chooseFsUpload(c.groupDrawerDirectory)
    change(h)
    h.input.files = [h.up.file]
    h.input.onchange()
    assert.equal(c.state.fs.upload, null)
    assert.equal(h.calls.length, 0)
  }
})

function phoneBatch(names, options = {}) {
  const h = fixture(options)
  const c = h.context
  const nodes = new Map()
  let serial = 0
  c.$ = id => {
    if (!nodes.has(id)) nodes.set(id, { style:{}, classList:{remove(){}}, closest:()=>null, click(){} })
    return nodes.get(id)
  }
  Object.assign(c, { I18N:{lang:'zh'}, activeGatewayHealth:()=>null, uuid:()=>String(++serial),
    document:{body:{classList:{contains:k=>k==='phone-portrait'}}} })
  c.state.fs.upload = null
  c.chooseFsUpload({path:'/files',valid:()=>true})
  const picker = c.$('fs-file-input')
  assert.equal(picker.multiple,true)
  picker.files = names.map(name=>Object.assign(new Blob([name]),{name}))
  picker.onchange()
  return { ...h, batch:c.state.fs.transfers }
}

test('竖屏上传按选择顺序逐个校验，文件页切换目录后仍使用原目录，只保留轻量回执', async () => {
  const {context:c,batch,calls} = phoneBatch(['a','b','c'])
  c.state.fs.path='/other'
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(c.state.fs.upload,null)
  assert.deepEqual(calls.map(r=>r.path),['/files','/files','/files'])
  assert.deepEqual(calls.map(r=>r.name),['a','b','c'])
  assert.equal(new Set(calls.map(r=>r.session)).size,3)
  assert.deepEqual(Array.from(batch.receipts,r=>r.name),['a','b','c'])
  assert.ok(batch.receipts.every(r=>!r.file))
  assert.equal(batch.waiting.length,0)
})

test('取消当前文件后才推进等待项，迟到的写入结果不会重复推进',async()=>{
  let release
  const {context:c,batch,calls} = phoneBatch(['first','last'],{upload:({name,sha256})=>name==='first'?
    new Promise(resolve=>{release=()=>resolve({status:201,json:{sha256}})}):null})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,1)
  await c.cancelFsUpload()
  release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls.map(r=>r.name),['first','last'])
  assert.deepEqual(Array.from(batch.receipts,r=>r.name),['last'])
})

test('主机改变后队列不再发送下一项，旧结果不能覆盖新的任务',async()=>{
  let release
  const h = phoneBatch(['first','private'],{probe:()=>new Promise(resolve=>{release=resolve})})
  await new Promise(resolve=>setImmediate(resolve))
  h.invalidate()
  const replacement = h.context.state.fs.transfers = {}
  release({ok:true,partialSize:0})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(h.calls.length,0)
  assert.equal(h.context.state.fs.transfers,replacement)
  assert.equal(h.batch.receipts.length,0)
})
