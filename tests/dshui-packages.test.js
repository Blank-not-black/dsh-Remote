'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { packDshui } = require('../packages/plugin/dshui-archive.mjs')
const { createPagePackages } = require('../packages/plugin/dshui-packages.mjs')
const { createRemoteExtensions, createExtensionPolicy, extensionAdministration } = require('../packages/plugin/remote-extensions.mjs')
const { publishPageData } = require('../packages/plugin/remote-extension-sdk.mjs')
const { manageGrants, readGrants } = require('../packages/plugin/extension-grants.mjs')
const extensionId = 'dshui:sample'
const actor = {scope:'device:A',readOnly:true}
function pack(text, changes={}, pageChanges={}) {
  return packDshui({
    manifest:{extensionId,name:'Demo',version:'1.0',protocols:[1],entries:['plugins'],required:['display.text'],...changes},
    page:{meta:{id:'main',title:text},state:{remote:{}},body:{type:'Text',text},...pageChanges}
  }).toString('base64')
}
function fixture(t, id = extensionId, capabilities = ['display.text']) {
  const extensionId = id
  const dir = fs.mkdtempSync(join(tmpdir(),'dshui-check-'))
  let runtime, manager, admin
  function stop() { manager?.dispose();runtime?.dispose() }
  t.after(()=>{stop();fs.rmSync(dir,{recursive:true,force:true})})
  function boot() {
    stop()
    runtime = createRemoteExtensions({...createExtensionPolicy(()=>readGrants(dir)),
      publishPageData:(id,data)=>manager.publish(id,data)})
    admin = extensionAdministration(runtime)
    manager = createPagePackages(dir,admin)
  }
  boot()
  const list = () => manager.manage({action:'packages.list'})
  const change = (action,archive,revision=list().revision)=>manager.manage({action:'packages.'+action,extensionId,archive,revision})
  const allow = () => {
    const keys = {enabled:true,entries:[{id:'A',hostStateReadOnly:true}]}
    const state = manageGrants(dir,admin,keys,{action:'list',deviceId:'A'})
    const {version} = state.extensions.find(e=>e.extensionId === extensionId)
    manageGrants(dir,admin,keys,{action:'save',deviceId:'A',revision:state.revision,extensionId,version,methods:[],resources:[],context:{}})
  }
  const visible = async (scope=actor.scope) => (await runtime.list({...actor,scope})).extensions.length
  const open = async pageId => (await runtime.render({extensionId,entry:'plugins',capabilities,...(pageId?{pageId}:{})},actor)).page
  return {dir,boot,change,allow,visible,open,list,get runtime(){return runtime}}
}

test('随 Skill 交付的电脑速览示例经过检查、导入、独立设备授权才可读取',async t=>{
  const {example} = JSON.parse(fs.readFileSync(join(__dirname,'../public/page-skill.json'),'utf8'))
  const {CAPABILITIES} = require('../public/remote-extensions.js')
  const fx=fixture(t,'dshui:machine',CAPABILITIES)
  assert.equal(fx.change('inspect',example).package.source,'system')
  assert.equal(fx.list().packages.length,0)
  fx.change('install',example)
  assert.equal(await fx.visible(),0)
  fx.allow()
  assert.equal(await fx.visible(),1)
  assert.equal(await fx.visible('device:B'),0)
  const {state,meta}=await fx.open()
  assert.equal(meta.title,'电脑速览')
  assert.equal(typeof state.remote.memory,'number')
  fx.change('disable')
  assert.equal(await fx.visible(),0)
})

test('owner imports in place, grants do not leak to changed bytes, old pages close and rollback survives restart',async t=>{
  const fx = fixture(t)
  const first = pack('A')
  const before = fx.list().revision
  assert.equal(fx.change('inspect',first).package.name,'Demo')
  assert.equal(fx.list().packages.length,0)
  assert.equal(fx.change('install',first).packages[0].enabled,true)
  assert.throws(()=>fx.change('remove',undefined,before),{code:'PACKAGE_CHANGED'})
  assert.equal(await fx.visible(),0)
  fx.allow()
  assert.equal(await fx.visible('device:B'),0)
  assert.equal(await fx.visible(),1)
  const page = await fx.open()
  assert.equal(page.meta.title,'A')
  assert.throws(()=>fx.change('install','AA=='),{code:'PACKAGE_INVALID'})
  assert.equal((await fx.open(page.pageId)).meta.title,'A')
  assert.equal(fx.change('install',pack('B')).packages[0].previousVersion,'1.0')
  assert.equal(await fx.visible(),0)
  fx.allow()
  await assert.rejects(()=>fx.open(page.pageId),{code:'page-not-found'})
  assert.equal((await fx.open()).meta.title,'B')
  fx.change('disable')
  fx.boot()
  assert.equal(await fx.visible(),0)
  assert.equal(fx.list().packages[0].enabled,false)
  fx.change('enable')
  assert.equal((await fx.open()).meta.title,'B')
  fx.change('rollback')
  assert.equal(await fx.visible(),0)
  fx.allow()
  assert.equal((await fx.open()).meta.title,'A')
  fx.change('remove')
  assert.equal(await fx.visible(),0)
  fx.change('install',first)
  assert.equal(await fx.visible(),0)
  fx.change('remove')
  fx.boot()
  assert.equal(fx.list().packages.length,0)
})

test('package format rejects active content, spoofed namespaces and invalid state without changing the store',t=>{
  const fx = fixture(t)
  assert.throws(()=>fx.runtime.register({extensionId,name:"reserved",version:"1",entries:["plugins"],protocols:[1]},{}),{code:'invalid-source'})
  for (const payload of [
    pack('x',{extensionId:'example.monitor:panel'}),pack('x',{dataSource:'file'}),
    pack('x',{permissions:['secrets.read']}),pack('x',{entries:['home']}),
    pack('x',{dataSource:'system'},{state:{remote:{cpu:42}}}),
    pack('x',{}, {actions:{a:{type:'call',method:'write',params:{}}}}),
    pack('x',{}, {body:{type:'WebView'}})
  ]) assert.throws(()=>fx.change('install',payload),{code:'PACKAGE_INVALID'})
  assert.equal(fx.list().packages.length,0)
  const store = join(fx.dir,'dshui-packages.json')
  fs.writeFileSync(store,'bad')
  assert.throws(()=>fx.change('install',pack('x')),{code:'PACKAGE_CHANGED'})
  assert.equal(fs.readFileSync(store,'utf8'),'bad')
  assert.throws(()=>fx.boot())
})

test('a trusted plugin publishes public snapshots only to its installed feed and can disconnect',async t=>{
  const fx = fixture(t)
  fx.change('install',pack('Feed',{dataSource:'feed'}))
  fx.allow()
  const {pageId,state} = await fx.open()
  assert.equal(state.remote.connected,false)
  assert.equal(publishPageData('dshui:unknown',{jobs:1}),false)
  assert.equal(publishPageData(extensionId,{jobs:10}),true)
  const updated = await fx.open(pageId)
  assert.equal(updated.revision,2)
  assert.equal(updated.state.remote.feed.jobs,10)
  assert.throws(()=>publishPageData(extensionId,{jobs:'x'.repeat(17000)}))
  assert.equal(publishPageData(extensionId,null),true)
  assert.equal((await fx.open(pageId)).state.remote.feed,null)
  fx.change('disable')
  assert.equal(publishPageData(extensionId,{jobs:10}),false)
})

test('chart data updates in place, but a replacement archive cannot inherit a grant or an open page', async t => {
  const fx = fixture(t)
  const archive = type => pack('Series', { dataSource: 'feed', optional: ['data.chart'] }, {
    body: { type, requires: ['data.chart'], values: { bind: 'remote.feed.samples' }, fallback: { type: 'Text', text: 'Trend' } },
  })
  fx.change('install', archive('LineChart'))
  fx.allow()
  const { pageId } = await fx.open()
  assert.equal(publishPageData(extensionId, { samples: [5, 2, 3] }), true)
  const updated = await fx.open(pageId)
  assert.equal(updated.pageId, pageId)
  assert.deepEqual(updated.state.remote.feed.samples, [5, 2, 3])
  fx.change('install', archive('BarChart'))
  assert.equal(await fx.visible(), 0)
  fx.allow()
  await assert.rejects(() => fx.open(pageId), { code: 'page-not-found' })
  assert.equal((await fx.open()).body.type, 'BarChart')
})

test('配套皮肤按实例和设备授权按需读取，替换皮肤、回滚和重启沿用页面包生命周期',async t=>{
  const {studio} = JSON.parse(fs.readFileSync(join(__dirname,'../public/page-skill.json'),'utf8'))
  const {CAPABILITIES} = require('../public/remote-extensions.js')
  const extensionId = 'dshui:studio'
  const fx=fixture(t,extensionId,CAPABILITIES)
  const doc = JSON.parse(Buffer.from(studio,'base64'))
  const change = props=>Buffer.from(JSON.stringify({...doc,skin:{...doc.skin,...props}})).toString('base64')
  const info=fx.change('inspect',studio).package
  assert.deepEqual(info.titles,['概览','运行详情','随手记'])
  assert.equal(info.skin.id,doc.skin.id)
  assert.equal(info.skin.colors,undefined)
  assert.equal(fx.list().packages.length,0)
  fx.change('install',studio)
  const admin = extensionAdministration(fx.runtime).catalog().find(row=>row.extensionId===extensionId)
  assert.equal(admin.skinName,doc.skin.name)
  assert.deepEqual(admin.pageTitles,info.titles)
  assert.equal(admin.companion,undefined)
  await assert.rejects(fx.open())
  fx.allow()
  await assert.rejects(fx.runtime.render({extensionId,capabilities:['display.text']},actor))
  const page = await fx.open()
  assert.equal(page.meta.dshui.pages.length,2)
  assert.equal(page.meta.dshui.skin.colors,undefined)
  assert.equal(typeof page.state.remote.cpu,'number')
  const skin = (pageId,owner=actor)=>fx.runtime.render({extensionId,pageId,companion:true},owner)
  await assert.rejects(skin(undefined))
  await assert.rejects(skin(page.pageId,{...actor,scope:'device:B'}))
  assert.deepEqual((await skin(page.pageId)).skin,doc.skin)
  assert.throws(()=>fx.change('install',change({script:'forbidden'})),{code:'PACKAGE_INVALID'})
  assert.deepEqual((await skin(page.pageId)).skin,doc.skin)
  fx.change('install',change({revision:2}))
  await assert.rejects(skin(page.pageId))
  assert.equal(await fx.visible(),0)
  fx.allow()
  const updated = await fx.open()
  assert.equal((await skin(updated.pageId)).skin.revision,2)
  fx.change('rollback')
  await assert.rejects(skin(updated.pageId))
  fx.boot()
  assert.equal(await fx.visible(),0)
  fx.allow()
  const restored=await fx.open()
  assert.deepEqual((await skin(restored.pageId)).skin,doc.skin)
  fx.change('disable')
  await assert.rejects(skin(restored.pageId))
})

test('system source pushes real samples to an open, authorized page',async t=>{
  const fx = fixture(t)
  fx.change('install',pack('System',{dataSource:'system'}))
  fx.allow()
  const {pageId,state} = await fx.open()
  assert.ok(state.remote.cpu>=0 && state.remote.cpu<=100)
  assert.ok(state.remote.memory>=0 && state.remote.memory<=100)
  const result = await fx.runtime.events({extensionId,pageId,sinceRevision:1,wait:6500},actor)
  assert.equal(result.events[0].type,'state.patch')
  assert.ok((await fx.open(pageId)).state.remote.uptime>=state.remote.uptime)
})
