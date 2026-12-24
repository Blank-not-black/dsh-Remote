'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, readFileSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { manageGrants, readGrants } = require('../packages/plugin/extension-grants.mjs')

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'remote-grants-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const keys = {enabled:true,entries:[{id:'A'},{id:'B',hostStateReadOnly:true}]}
  const ext = {extensionId:'sample:panel',version:'1.0.0',resources:['icon'],
    methods:[{id:'view',effect:'read'},{id:'change',effect:'write'}]}
  const closed = []
  const admin = {catalog:()=>[ext],invalidate:(...args)=>closed.push(args)}
  const call = (args={})=>manageGrants(dir,admin,keys,{deviceId:'A',action:'list',...args})
  const save = (args={})=> call({action:'save',version:ext.version,extensionId:ext.extensionId,
    methods:['view'],resources:['icon'],context:{},revision:call({deviceId:args.deviceId||'A'}).revision,...args})
  return {dir,call,save,closed,ext,keys}
}

test('owner grants derive effects from the catalog and recheck device restrictions',t=>{
  const {call,save,closed,keys}=fixture(t)
  assert.throws(()=>save({methods:['change']}),{code:'WRITE_DENIED'})
  assert.throws(()=>save({deviceId:'B',methods:['change'],confirmWrite:true}),{code:'WRITE_DENIED'})
  assert.throws(()=>save({resources:['unknown']}),{status:400})
  assert.throws(()=>save({context:{user:'someone'}}),{status:400})
  assert.equal(closed.length,0)
  assert.deepEqual(save({methods:['change'],confirmWrite:true}).grants[0].methods,{change:'write'})
  assert.deepEqual(closed,[['device:A','sample:panel']])
  assert.equal(call({deviceId:'B'}).grants.length,0)
  assert.throws(()=>call({deviceId:'B',action:'revoke',rule:0,revision:call({deviceId:'B'}).revision}),{status:400})
  const revision = call().revision
  keys.entries[0].hostStateReadOnly = true
  assert.throws(()=>save({rule:0,revision}),{code:'GRANTS_CHANGED'})
  assert.deepEqual(save({rule:0}).grants[0].methods,{view:'read'})
  keys.entries[0].expiresAt = 1
  assert.throws(()=>save({rule:0}),{code:'DEVICE_DISABLED'})
  assert.equal(call({action:'revoke',rule:0,revision:call().revision}).grants.length,0)
})

test('context edits, resource validation and stale versions preserve unrelated grants',t=>{
  const {call,save,dir,ext}=fixture(t)
  save({deviceId:'B'})
  save()
  assert.throws(()=>save(),{code:'DUPLICATE_CONTEXT'})
  ext.dynamicResources=true
  assert.throws(()=>save({resources:['../file']}),{status:400})
  save({context:{sessionId:'s1'},resources:['image']})
  assert.throws(()=>save({rule:2,context:{}}),{code:'DUPLICATE_CONTEXT'})
  assert.equal(save({rule:2,context:{workspaceId:'w1'}}).grants[1].context.workspaceId,'w1')
  ext.version='2.0.0'
  assert.throws(()=>save({rule:1}),{status:409})
  call({action:'revoke',rule:1,revision:call().revision})
  assert.deepEqual(readGrants(dir).map(r=>r.scope),['device:B','device:A'])
  const file=join(dir,'remote-extension-grants.json')
  for (const bad of ['[{}]', ' '.repeat(65537)+'[]']) {
    writeFileSync(file,bad)
    assert.throws(()=>call(),{code:'INVALID_GRANT_FILE'})
    assert.equal(readFileSync(file,'utf8'),bad)
  }
})
