'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
require('../public/device-hub.js')
const {hosts,summary}=global.DshDeviceHub

test('routes collapse by computer and credential, never by display name',()=>{
  const state={server:'http://one',token:'a',servers:[
    {url:'http://one',token:'a',pairing:{id:'one'},computer:'Desk'},
    {url:'http://two',token:'a',pairing:{id:'one'},computer:'Desk'},
    {url:'http://two',token:'b',pairing:{id:'one'},computer:'Desk'},
    {url:'http://three',token:'a',treeHost:'two',computer:'Desk'}
  ]}
  const all=hosts(state,(id,token)=>id+token)
  assert.equal(all.length,3)
  assert.deepEqual(all.map(h=>h.name),['Desk','Desk (2)','Desk (3)'])
  assert.deepEqual(all.map(h=>h.active),[true,false,false])
  assert.equal(all[0].entries.length,2)
  assert.ok(!JSON.stringify(all.map(h=>h.name)).includes('http'))
})
test('overview keeps equal conversation IDs separate, prioritizes pending and sorts by explicit opens',()=>{
  const all=[{key:'1'},{key:'2'}]
  const snapshots=new Map([
    ['1',{rows:[{id:'a',running:true},{id:'b'},{id:'skip'}],pending:['a'],pinned:['a'],opened:[['b',2]]}],
    ['2',{rows:[{id:'a',running:true},{id:'c'},{id:'d'}],pending:[],pinned:['c'],opened:[['d',4]]}]
  ])
  const result=summary(all,snapshots)
  assert.deepEqual(result.pending.map(s=>s.host.key),['1'])
  assert.deepEqual(result.running.map(s=>s.host.key),['2'])
  assert.deepEqual(result.pinned.map(s=>s.id),['c'])
  assert.deepEqual(result.recent.map(s=>s.id),['d','b'])
})
test('mobile workflow ships the device view without the guided overlay',()=>{
  const html=fs.readFileSync('public/index.html','utf8')
  assert.match(html,/data-view="view-devices"/)
  assert.match(html,/id="pair-progress"/)
  assert.doesNotMatch(html,/onboarding\.(js|css)/)
  assert.doesNotMatch(fs.readFileSync('public/app.js','utf8'),/DshOnboarding/)
})
