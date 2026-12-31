'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
const source = fs.readFileSync(path.join(__dirname, '../public/desktop/desktop.js'), 'utf8')
const hostA = 'a'.repeat(32), hostB = 'b'.repeat(32)
function route(id, group, host, token = id) {
  return { id, group, url:'https://' + id + '.test', token, pairing:{ id:host, source:'manual', excluded:[] } }
}
function fixture() {
  const a = route('a','A',hostA), b = route('b','B',hostB)
  const state = { servers:[a,b], groups:['A','B','empty'], activeGroup:'A', groupActive:{ A:'a', B:'b' },
    autoSelect:{ A:true, B:false }, server:a.url, token:a.token, serverLatency:{}, gatewayHealth:{} }
  const values = {}, probes = [], answers = [], inputs = {}, streams = []
  const c = vm.createContext({
    state, DshSessionCache:require('../public/session-cache.js'), URL, clearTimeout, location:{origin:'https://browser.test'}, window:{}, I18N:{lang:'zh'},
    LS:{get:(k,d)=>values[k]??d, set:(k,v)=>{values[k]=v}, del:k=>delete values[k]},
    $:id=>inputs[id]??={value:''}, prompt:()=>answers.shift(), t:key=>key, toast(){},
    hostDescribeFailures:0, hostDescribeRetryTimer:null, clientIdHeaders:()=>({}),
    captureConnection:()=>{const {server,token}=state;return {valid:()=>server===state.server&&token===state.token}},
    resetFsForServerDesktop(){}, refreshSessions(){}, openStreams(){streams.push(state.server)},
    refreshHostDescriptionDesktop(){}, refreshWorkbench(){}, showView(){}, historyCacheScope:()=>'', clearSessionCache(){},
    DshNetwork:{
      pairingAddresses:async (url,token,host)=>{probes.push(['proof',url,token,host]);return {id:host}},
      probeGateway:async (url,o)=>{probes.push(['live',url,o.headers?.authorization,o.verifyHost]);return 7}
    }
  })
  c.window.DshHistory={cacheClear(){}}
  vm.runInContext(source.slice(source.indexOf('function newServerId()'),source.indexOf('var connectionHealthMonitor'))+
    source.slice(source.indexOf('async function saveAccessTokenDesktop()'),source.indexOf('async function start()')),c)
  c.renderServers=()=>{}
  return { c,state,a,b,values,probes,answers,streams }
}
test('desktop restores only a group member and keeps shared mobile route metadata on save',()=>{
  const { c,state,b,values }=fixture()
  Object.assign(b,{computer:'Laptop',computerAuto:false,cacheRelayPin:'f'.repeat(64),cacheRelayOrigin:b.url,relayOwner:'owner'})
  const saved={...state,activeGroup:'B',groupActive:{B:'a',empty:'a'},hostNumbers:{[hostB]:2},hostAliases:{[hostB]:'备用电脑'},primaryHostId:hostB}
  values['servers-v2']=JSON.stringify(saved)
  c.loadServers()
  assert.equal(state.server,b.url)
  assert.equal(state.token,b.token)
  c.saveServers()
  const after=JSON.parse(values['servers-v2'])
  assert.deepEqual(after.hostNumbers,saved.hostNumbers)
  assert.deepEqual(after.hostAliases,saved.hostAliases)
  assert.equal(after.primaryHostId,hostB)
  for(const key of Object.keys(b))assert.deepEqual(after.servers[1][key],b[key])
  values['servers-v2']=JSON.stringify({...saved,activeGroup:'empty'})
  c.loadServers()
  assert.equal(state.server,'')
  assert.equal(state.token,'')
})
test('desktop round-trip retains mobile pauses and removal exclusions, never silently selects a different computer',()=>{
  const {c,state,a,values}=fixture()
  const removed='f'.repeat(32)
  values['servers-v2']=JSON.stringify({...state,disconnected:true,pausedRouteId:a.id,
    removedLocalHosts:[removed],pausedHostIds:[hostA]})
  c.loadServers()
  assert.equal(state.token,'')
  c.saveServers()
  const after=JSON.parse(values['servers-v2'])
  assert.deepEqual(after.pausedHostIds,[hostA])
  assert.equal(after.pausedRouteId,a.id)
  assert.deepEqual(after.removedLocalHosts,[removed])
  values['servers-v2']=JSON.stringify({...after,disconnected:false,activeGroup:'B',activeHostId:hostA,pausedHostIds:[]})
  c.loadServers()
  assert.equal(state.token,'')
  assert.equal(state.resumeHostId,hostA)
})
test('desktop automatic selection cannot borrow origin, another host or another grant',async()=>{
  const { c,state,a,probes }=fixture()
  state.servers.push(route('peer','A',hostB,a.token),route('other','A',hostA,'other'),route('backup','A',hostA,a.token))
  assert.deepEqual(Array.from(c.serverCandidates(),s=>s.id),['a','backup'])
  await c.selectFastestServer({silent:true})
  assert.deepEqual(probes.filter(p=>p[0]==='proof').map(p=>p[3]),[hostA,hostA])
  state.activeGroup='empty'
  assert.equal(c.serverCandidates().length,0)
})
test('desktop does not guess which grant or host to use when an old selection is missing',()=>{
  const { c,state,values,a,b }=fixture()
  const extra = {...b,group:a.group,token:a.token}
  state.groupActive.A='gone'
  values['servers-v2']=JSON.stringify({...state,servers:[a,extra]})
  c.loadServers()
  assert.equal(state.server,'')
  assert.equal(state.token,'')
})
test('desktop background selection leaves a disconnected address book idle until a user chooses a host',async()=>{
  const { c,state,values,probes,streams,b }=fixture()
  values['servers-v2']=JSON.stringify({...state,disconnected:true})
  c.loadServers()
  await c.selectFastestServer({silent:true})
  assert.deepEqual(probes,[])
  assert.deepEqual(streams,[])
  assert.equal(state.token,'')
  await c.selectFastestServer({targetGroup:b.group,targetId:b.id})
  assert.equal(state.server,b.url)
  assert.equal(state.token,b.token)
  assert.equal(JSON.parse(values['servers-v2']).disconnected,false)
})
test('desktop manual host switch checks exactly the selected route and persists only success',async()=>{
  const { c,state,a,b,probes,streams }=fixture()
  const other=route('other','B',hostA)
  state.servers.push(other)
  state.groupActive.B=other.id
  const proof=c.DshNetwork.pairingAddresses
  c.DshNetwork.pairingAddresses=async()=>null
  await c.selectFastestServer({targetGroup:'B',targetId:b.id})
  assert.equal(state.server,a.url)
  assert.equal(state.groupActive.B,other.id)
  assert.deepEqual(probes,[])
  c.DshNetwork.pairingAddresses=proof
  await c.switchGroup('B',hostB)
  assert.equal(state.server,b.url)
  assert.equal(state.token,b.token)
  assert.equal(state.groupActive.B,b.id)
  assert.deepEqual(probes,[['proof',b.url,b.token,hostB],['live',b.url,'Bearer b',true]])
  assert.deepEqual(streams,[b.url])
})
test('desktop token edits, first address and deletion never reuse an unrelated selection',async()=>{
  const {c,state,a,b,answers}=fixture()
  state.groupActive.A=b.id
  c.$('desktop-token-input').value='rotated'
  await c.saveAccessTokenDesktop()
  assert.equal(a.token,'rotated')
  assert.equal(b.token,'b')
  state.activeGroup='empty'
  c.$('server-input').value='https://new.test'
  c.$('server-token-input').value='new-key'
  answers.push('new')
  await c.addServer()
  assert.equal(state.servers[2].token,'new-key')
  const current=c.currentServerEntry()
  c.removeServer(current.id)
  assert.notEqual(state.server,current.url)
  assert.notEqual(state.token,current.token)
})
test('desktop editing an inactive route does not rotate another computer in its group',async()=>{
  const {c,state,a,b,answers}=fixture()
  b.group='A'
  answers.push(b.url,'replacement','B','A')
  await c.editServer(b.id)
  assert.equal(b.token,'replacement')
  assert.equal(a.token,'a')
  assert.equal(state.token,'a')
})
test('desktop cold start waits for host proof before opening authenticated readers',async()=>{
  for(const accepted of [false,true]){
    const {c,state,values,streams,probes,a}=fixture()
    values['servers-v2']=JSON.stringify(state)
    const reads=[]
    let reply
    Object.assign(c,{doctorSessionHandoff:false,overviewStarting:true,bindUi(){},updateConn(){},renderWorkbench(){},
      restoreCachedSessionList(){},checkNotesOnStart(){},renderOverviewDesktop(){},showSettingsPage(){},
      refreshSessions(){reads.push(state.token)},refreshHostDescriptionDesktop(){reads.push(state.token)}})
    c.DshNetwork.pairingAddresses=()=>new Promise(resolve=>{reply=resolve})
    const start=source.indexOf('async function start()')
    vm.runInContext(source.slice(start,source.indexOf('\nstart()',start)),c)
    const boot=c.start()
    assert.deepEqual(streams,[])
    assert.deepEqual(reads,[])
    assert.equal(state.token,'')
    reply({id:accepted?hostA:hostB})
    await boot
    assert.deepEqual(streams,accepted?[a.url]:[])
    assert.deepEqual(reads,accepted?[a.token,a.token]:[])
    assert.equal(probes.length,accepted?1:0)
    assert.equal(state.token,accepted?a.token:'')
    assert.equal(JSON.parse(values['servers-v2']).servers[0].token,a.token)
  }
})
