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
function fixture(t) {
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
  const open = async pageId => (await runtime.render({extensionId,entry:'plugins',capabilities:['display.text'],...(pageId?{pageId}:{})},actor)).page
  return {dir,boot,change,allow,visible,open,list,get runtime(){return runtime}}
}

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
