'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const script = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8')
const app = script('app.js')
function section(start, end) {
  const a = app.indexOf(start), b = app.indexOf(end, a)
  assert.ok(a >= 0 && b > a, start)
  return app.slice(a, b)
}
function fixture() {
  const a = { id:'a', group:'A', token:'key-a', url:'http://192.168.1.1' }
  const b = { id:'b', group:'B', token:'key-b', url:'https://relay.example.test',
    pairing:{ id:'b'.repeat(32), source:'relay', excluded:[] } }
  const state = { activeGroup:'A', server:a.url, token:a.token, servers:[a,b], groups:['A','B'],
    groupActive:{ A:'a', B:'b' }, autoSelect:{}, serverLatency:{} }
  const calls = [], values = {}, fields = {}, messages = [], prompts = []
  const c = vm.createContext({
    URL, TextEncoder, TextDecoder, state, pairedGuard:{}, CAP:{isNativePlatform:()=>true},
    DshNetwork:{privateIPv4:hostname=>hostname.startsWith('192.168.')},
    $:id=>fields[id] ??= { value:'' }, toast:msg=>messages.push(msg), t:key=>key,
    prompt:()=>prompts.shift(), confirm:()=>true, displayServerUrl:url=>url, serverTitle:s=>s.url,
    LS:{ set:(k,v)=>{values[k]=v}, get:k=>values[k] }, renderServers(){},
    selectPersonalHost(){}, selectFastestServer(){}, schedulePairedRefresh(){},
    captureConnection:()=>({valid:()=>true}), resetFsForServer(){calls.push('reset')},
    openStreams:()=>calls.push('streams'), refreshAll:()=>calls.push('refresh'), syncBgConfig(){},
    showView:id=>calls.push(id), showSettingsPage:id=>calls.push(id), requestAnimationFrame(){},
    revealAddressGroup(){}, verifiedCachePeer(){}, cacheKeyFor(){}, connectionCacheReadKeys(){return []}, clearSessionCache(){},
    window:{ DshHistory:{cacheClear(){}} },
  })
  vm.runInContext(script('account-tree.js'), c)
  c.DshAccountTree=c.window.DshAccountTree
  vm.runInContext([
    section('function newServerId()', 'function serverCandidates('),
    section('function openAdvancedConnections(', 'function renderGroupDrawerSessions('),
    section('async function checkAddresses(', 'function renderServers('),
    section('function activateVerifiedRoute(', 'function offlineHistoryScopes('),
    section('async function addServer()', 'function switchGroup('),
  ].join('\n'), c)
  return { a,b,c,state,calls,messages,prompts,fields }
}
function stillA(state) {
  assert.deepEqual([state.activeGroup, state.server, state.token, state.groupActive.A],
    ['A','http://192.168.1.1','key-a','a'])
}
test('a relay detail opens its exact group even when another route for the same computer is preferred', () => {
  const { b,c,state,calls,fields,messages } = fixture()
  const direct = {...b, id:'lan', group:'C', url:'http://192.168.1.2'}
  state.groups.push('C')
  state.servers.push(direct)
  state.groupActive.C = direct.id
  const host = { id:b.pairing.id, entries:[direct,b], routes:[direct,b] }
  c.personalComputers = () => [host]
  c.openAdvancedConnections(host,b)
  assert.deepEqual(calls,['view-settings','servers'])
  assert.equal(fields['workflow-settings-servers-local'].open,true)
  assert.equal(state.inspectedGroup,'B')
  assert.equal(state.inspectedRoute,'b')
  stillA(state)
  host.routes.pop()
  c.openAdvancedConnections(host,b)
  assert.equal(messages.at(-1),'servers.stale')
  assert.equal(calls.length,2)
})
test('group speed tests verify each saved route in isolation without changing streams or active credentials', async () => {
  const { c,b,state,calls } = fixture(), probes = []
  const other = {...b,id:'other',token:'different',pairing:{id:'other'}}
  state.servers.push(other)
  c.pingServer = async (url,token,pairing,probe)=>{
    probes.push([url,token,pairing.id,probe.verifyHost])
    if(token===other.token)probe.denied=true
    return 147
  }
  await c.checkAddresses('B')
  assert.deepEqual(probes,[[b.url,b.token,b.pairing.id,true],[other.url,other.token,'other',true]])
  assert.equal(state.serverLatency[c.serverKey(b)],147)
  assert.equal(state.serverLatency[c.serverKey(other)],Infinity)
  assert.equal(state.addressIssues.get(other),'servers.verifyFailed')
  stillA(state)
  assert.deepEqual(calls,[])
})
test('a fast response cannot activate a denied or unavailable route, a stale response cannot override a new choice', async () => {
  const { c,b,state,calls,messages } = fixture()
  for(const key of ['denied','unavailable']){
    c.pingServer=async (url,token,pairing,probe)=>{probe[key]=true;probe.reason='Check this route';return 147}
    await c.checkAddresses('B',b)
    assert.equal(messages.at(-1),'Check this route')
    stillA(state)
  }
  for(const change of [()=>c.inspectGroup('A'),()=>{b.url='https://replacement.example.test'},()=>{b.pairing.id='different'}]){
    let finish
    c.pingServer=()=>new Promise(resolve=>{finish=resolve})
    const request=c.checkAddresses('B',b)
    change()
    finish(147)
    await request
    stillA(state)
  }
  assert.deepEqual(calls,[])
  c.pingServer=async()=>147
  await c.checkAddresses('B',b)
  assert.deepEqual([state.activeGroup,state.server,state.token],['B',b.url,b.token])
  assert.deepEqual(calls,['reset','streams','refresh'])
})
test('offline add, edit and delete retain the inspected pairing and never affect the active computer', async () => {
  const { c,b,state,calls,prompts,messages } = fixture()
  c.inspectGroup('B')
  c.$('server-input').value='http://192.168.1.2'
  prompts.push('direct')
  await c.addServer()
  const entry=state.servers.at(-1)
  assert.equal(entry.group,'B')
  assert.equal(entry.token,b.token)
  assert.equal(entry.pairing.id,b.pairing.id)
  assert.equal(entry.pairing.source,'manual')
  prompts.push('http://192.168.1.3','changed','B')
  c.editServer(entry.id)
  assert.equal(entry.note,'changed')
  assert.ok(b.pairing.excluded.includes('192.168.1.2'))
  c.removeServer(entry.id)
  assert.ok(b.pairing.excluded.includes('192.168.1.3'))
  b.cacheRelayOrigin=b.url
  b.cacheRelayPin='a'.repeat(64)
  prompts.push('https://other.example.test')
  c.editServer('b')
  assert.equal(messages.at(-1),'servers.pairAddress')
  assert.equal(b.url,b.cacheRelayOrigin)
  assert.equal(state.servers.length,2)
  stillA(state)
  assert.deepEqual(calls,[])
})
test('a legacy URL edit cannot implicitly forward its token or change credentials in the destination group', () => {
  const { c,b,state,prompts } = fixture()
  delete b.pairing
  prompts.push('https://other.example.test','','','A')
  c.editServer('b')
  assert.equal(b.token,'')
  assert.equal(state.servers[0].token,'key-a')
  stillA(state)
})
test('signed sync respects a deleted address after restart, accepts new routes and drops local additions on revocation', () => {
  const { c,state,prompts } = fixture()
  state.servers.pop()
  const device='a'.repeat(32), token='dt1_'+device+'.'+'z'.repeat(43)
  const removed='https://prior.example.test', direct='http://192.168.1.2'
  const host={id:'c'.repeat(32),name:'C',token,urls:[removed,direct]}
  const tree={account:'signed',device,devices:[{id:device,role:'manager'}],hosts:[host]}
  const sync=()=>c.DshAccountTree.mergeRoutes(state,tree,c.newServerId)
  assert.ok(sync())
  c.removeServer(state.servers.find(s=>s.url===removed).id)
  assert.ok(!JSON.stringify(state.excludedTreeRoutes).includes(token))
  assert.equal(state.excludedTreeRoutes.length,1)
  c.saveServers()
  state.excludedTreeRoutes=[]
  c.loadServers()
  assert.equal(state.excludedTreeRoutes.length,1)
  const original=state.servers.find(s=>s.url===direct)
  prompts.push('http://192.168.1.3','local','C')
  c.editServer(original.id)
  const next='https://new.example.test'
  host.urls.push(next)
  assert.ok(sync())
  assert.deepEqual(Array.from(state.servers,s=>s.url),['http://192.168.1.1','http://192.168.1.3',next])
  assert.equal(sync(),false)
  tree.devices[0].role='limited'
  assert.ok(sync())
  assert.equal(state.servers.length,1)
  stillA(state)
})
