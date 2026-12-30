'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
require('../public/device-hub.js')
const {hosts,hostNumbers,summary,routeSummary}=global.DshDeviceHub
const scope=(id,token)=>JSON.stringify([id,token])
test('本机别名跟随主机 ID，换网、换令牌、重扫、共享改名及离线重启都不会串名',()=>{
  const a='a'.repeat(32),b='b'.repeat(32)
  const pc=(id,token,url)=>({url,group:'默认',pairing:{id},token,computer:'DESKTOP-35VHSJ3',computerAuto:true})
  const state={servers:[pc(a,'old','http://lan'),pc(b,'old','http://other'),pc(a,'old','https://relay')],
    hostAliases:{[a]:'  家里台式机  ',[b]:'笔记本'},server:'http://lan',token:'old'}
  const rows=hosts(state,scope)
  assert.deepEqual(rows.map(h=>[h.name,h.original,h.active]),[['家里台式机','DESKTOP-35VHSJ3',true],['笔记本','DESKTOP-35VHSJ3',false]])
  const relink={...state,servers:[{...pc(a,'new','http://other'),computer:'共享名称',computerAuto:false},pc(b,'old','http://lan')]}
  const again=hosts(JSON.parse(JSON.stringify(relink)),scope)
  assert.deepEqual(again.map(h=>[h.name,h.active]),[['家里台式机',false],['笔记本',true]])
  assert.notEqual(again[0].key,rows[0].key)
  delete relink.hostAliases[a]
  assert.equal(hosts(relink,scope)[0].name,'共享名称')
})
test('本机改名只更新已知电脑，保存失败可重试，清除后恢复默认并过滤非法和遗留名称',()=>{
  const {hostAliases,setHostAlias}=global.DshDeviceHub
  const state={servers:['a','b','c'].map(id=>({id,pairing:{id},token:'t',url:'http://'+id,computer:'书房',computerAuto:false})),hostAliases:{b:'旧名'}}
  const before=JSON.stringify(state)
  assert.equal(setHostAlias(state,'b','新名',()=>false),false)
  assert.equal(JSON.stringify(state),before)
  for(const name of [' ', 'a\u202eB','\u200b','a\nb','x'.repeat(27),null,12]){
    assert.equal(setHostAlias(state,'b',name,()=>assert.fail()),false)
  }
  assert.equal(setHostAlias(state,'unknown','新名',()=>assert.fail()),false)
  assert.equal(setHostAlias(state,'b',' 书房 ',()=>true),true)
  assert.deepEqual(hosts(state,scope).map(h=>h.name),['书房 (2)','书房','书房 (3)'])
  assert.equal(setHostAlias(state,'c','书房',()=>true),true)
  assert.deepEqual(hosts(state,scope).map(h=>h.name),['书房 (3)','书房','书房 (2)'])
  assert.equal(setHostAlias(state,'b','',()=>true),true)
  assert.deepEqual(state.hostAliases,{c:'书房'})
  assert.deepEqual(hostAliases(state.servers,{x:'丢弃',a:'\ud800',b:{},c:' 💻办公 '}),{c:'💻办公'})
  assert.deepEqual(hostAliases([],state.hostAliases),{})
  assert.deepEqual(hostAliases(state.servers,'bad'),{})
  assert.equal(state.servers.some(s=>s.computer!=='书房'),false)
})
test('device overview counts only slots on active subscriptions including pending activations',()=>{
  const summary=global.DshDeviceHub.relaySummary
  const billing={known:true,services:[{active:true,seats:[{}, {pending:true}]},{active:false,seats:[{}]},{active:true,seats:[]}]}
  assert.match(summary({billing}),/2 \/ 6 台.*剩余 4 个名额/)
  billing.maxHosts=5
  billing.services[0].maxHosts=2
  assert.match(summary({billing}),/2 \/ 7 台.*剩余 5 个名额/)
  assert.match(summary({billing:{known:true,hosts:[{linkable:'old'}]}}),/绑定/)
  assert.doesNotMatch(summary({billing:{...billing,known:false}}),/名额/)
})
test('cloud candidates are saved computers outside the active roster, never a second route or a restricted view',()=>{
  const data={device:'phone',devices:[{id:'phone',role:'manager'}],hosts:[{id:'home'}]}
  const rows=hosts({servers:[{token:'a',url:'http://one',pairing:{id:'home'}},
    {token:'a',url:'https://relay',pairing:{id:'home'}},
    {token:'b',url:'http://two',pairing:{id:'second'}},
    {token:'b',url:'http://unknown'}]},scope)
  const other=()=>global.DshDeviceHub.otherComputers(data,rows).map(h=>h.id)
  assert.deepEqual(other(),['second'])
  data.devices[0].role='limited'
  assert.deepEqual(other(),[])
  data.devices[0].role='manager';data.hosts.push({id:'second'})
  assert.deepEqual(other(),[])
})

test('one physical computer, separate credentials for previews and reconnects',()=>{
  const state={server:'http://one',token:'a',servers:[
    {url:'http://one',token:'a',pairing:{id:'one'},computer:'Desk',group:'local'},
    {url:'https://relay',token:'a',pairing:{id:'one',source:'relay'},group:'remote'},
    {url:'http://one',token:'b',pairing:{id:'one'},computer:'Desk'},
    {url:'http://three',token:'a',treeHost:'two',computer:'Desk'}
  ]}
  const all=hosts(state,scope)
  assert.deepEqual(all.map(h=>h.name),['Desk','Desk (2)'])
  assert.deepEqual(all.map(h=>h.active),[true,false])
  assert.equal(all[0].routes.length,3)
  assert.deepEqual(all[0].entries.map(s=>s.token),['a','a'])
  assert.equal(routeSummary(all[0],state),'直连（当前） · 中转')
  state.server='https://relay'
  assert.equal(hosts(state,scope)[0].key,all[0].key)
  assert.equal(routeSummary(hosts(state,scope)[0],state),'直连 · 中转（当前）')
  state.server='http://one'
  state.token='b'
  const switched=hosts(state,scope)
  assert.equal(switched.length,2)
  assert.notEqual(switched[0].key,all[0].key)
  assert.deepEqual(switched[0].entries.map(s=>s.token),['b'])
})

test('old address groups and notes never become computers even if their names or access tokens match',()=>{
  const servers=Array.from({length:13},(_,i)=>({url:'http://old'+i,group:i<8?'test':'默认',note:'test',token:'a'}))
  const state={server:'http://direct',token:'a',activeGroup:'test',servers}
  servers.push({url:state.server,group:'test',pairing:{id:'one',source:'saved'},token:'a'},
    {url:'https://relay',group:'test',pairing:{id:'one',source:'relay'},token:'a'})
  const before=structuredClone(state)
  const all=hosts(state,scope)
  assert.deepEqual(all.map(h=>[h.name,h.active,h.routes.length]),[['test',true,2]])
  assert.deepEqual(state,before)
  state.server='http://old1'
  assert.equal(hosts(state,scope)[0].active,false)
  assert.deepEqual(hosts({...state,servers:servers.slice(0,13)},scope),[])
})

test('fallback labels avoid address notes and distinguish same-name computers with independent IDs',()=>{
  const state={servers:[
    {group:'默认',url:'http://one',token:'a',note:'http://private',pairing:{id:'one',localName:'desktop.local'}},
    {group:'默认',url:'http://two',token:'a',pairing:{id:'two',localName:'desktop.local'}},
    {group:'默认',url:'https://example',token:'a',pairing:{id:'three',source:'relay'},note:'公网中转'},
    {group:'默认',url:'http://other',token:'',pairing:{id:'four'}}
  ]}
  assert.deepEqual(hosts(state,scope).map(h=>[h.name,h.original]),[['主机1','desktop'],['主机2','desktop'],['主机3',undefined]])
})

test('主机编号按电脑身份保存，新增、重排和切换直连中转都不改变已有编号',()=>{
  const pc=(id,computer)=>({url:'http://'+id,pairing:{id},token:id,computer,computerAuto:true})
  const a=pc('a','DESKTOP-1234567'),b=pc('b','very-long-home-office-machine')
  const state={servers:[a],server:a.url,token:a.token}
  state.hostNumbers=hostNumbers(state.servers)
  state.servers.unshift(b,{...a,url:'https://relay',pairing:{id:'a',source:'relay'}})
  state.hostNumbers=hostNumbers(state.servers,state.hostNumbers)
  state.server='https://relay'
  const restored=JSON.parse(JSON.stringify(state))
  assert.deepEqual(hosts(restored,scope).map(h=>[h.name,h.original,h.active]),[
    ['主机1',a.computer,true],['主机2',b.computer,false]])
  restored.servers=[pc('c','new'),b]
  assert.deepEqual(hostNumbers(restored.servers,restored.hostNumbers),{b:2,c:1})
  assert.deepEqual(hostNumbers([a,b],{a:2,b:2}),{a:2,b:1})
})

test('明确命名优先于编号，旧版匹配本机名时使用短名，保留无法判定的长名字',()=>{
  const servers=['DESKTOP-1234567','hp-office','办公室的开发用笔记本电脑','主机1','LAPTOP-7654321'].map((computer,i)=>({
    url:'http://pc'+i,token:'token',computer,pairing:{id:String(i)}
  }))
  servers[1].pairing.localName='HP-OFFICE.local'
  servers[4].computerAuto=false
  const names=hosts({servers},scope).map(h=>h.name)
  assert.equal(new Set(names).size,servers.length)
  assert.deepEqual(names.slice(1),['主机2',servers[2].computer,'主机1',servers[4].computer])
  assert.equal(names[0],'主机3') // 主机1 is explicit, 主机2 already belongs to HP.
  assert.deepEqual(hosts({servers:[servers[0],servers[3]]},scope).map(h=>h.name),['主机2','主机1'])
})

test('两台电脑时长名字或窄屏不收进菜单，三台及以上仍按空间收起',()=>{
  const {compactSwitch}=global.DshDeviceHub
  const pcs=['主机1','主机2','主机3','主机4'].map(name=>({name}))
  const long={name:'办公室的开发用笔记本电脑'}
  assert.equal(compactSwitch([pcs[0],long],240),false)
  assert.equal(compactSwitch(pcs.slice(0,3),380),false)
  assert.equal(compactSwitch(pcs.slice(0,3),320),true)
  assert.equal(compactSwitch([pcs[0],pcs[1],long],400),true)
  assert.equal(compactSwitch(pcs,700),true)
  let reads=0
  const measure=()=>{reads++;return 320}
  assert.equal(compactSwitch(pcs.slice(0,2),measure),false)
  assert.equal(compactSwitch([pcs[0],pcs[1],long],measure),true)
  assert.equal(compactSwitch(pcs,measure),true)
  assert.equal(reads,0)
  assert.equal(compactSwitch(pcs.slice(0,3),measure),true)
  assert.equal(reads,1)
})

test('computer switch tries direct routes before relay and never changes computer if an address was reassigned',async()=>{
  const source=fs.readFileSync('public/app.js','utf8')
  const token='a',routes=[
    {id:'1',group:'LAN',url:'http://lan',token,pairing:{id:'one'}},
    {id:'2',group:'cloud',url:'https://relay',token,pairing:{id:'one',source:'relay'}},
    {id:'3',group:'other',url:'http://stale',token:'old',pairing:{id:'one'}}
  ]
  const state={servers:routes,server:'http://current',token,autoSelect:{},groupActive:{},activeGroup:'current'}
  const calls=[],noop=()=>{}
  const api={state,DshDeviceHub:global.DshDeviceHub,personalComputers:()=>hosts(state,scope),captureConnection:()=>({valid:()=>true}),
    serverToken:s=>s.token,pingServer:async url=>{calls.push(url);return url==='http://lan'?Infinity:20},
    LS:{set:noop},selectFastestServer:noop,resetFsForServer:noop,saveServers:change=>Object.assign(state,change),renderServers:noop,syncBgConfig:noop,
    schedulePairedRefresh:noop,openStreams:noop,refreshHostDescription:noop}
  require('node:vm').runInNewContext(source.slice(source.indexOf('async function selectPersonalHost('),source.indexOf('function mountDeviceHub()')),api)
  const choose=()=>api.selectPersonalHost(api.personalComputers()[0],()=>true)
  assert.ok(await choose())
  assert.deepEqual(calls,['http://lan','https://relay'])
  assert.equal(state.activeGroup,'cloud')
  api.pingServer=async ()=>{routes[0].pairing.id='other';return 10}
  assert.equal(await choose(),false)
  assert.equal(state.server,'https://relay')
  routes[0].pairing.id='one'
  calls.length=0
  api.pingServer=async url=>{calls.push(url);return 11}
  assert.ok(await choose())
  assert.deepEqual(calls,['http://lan'])
})

test('renaming a second computer updates its matching saved pairing without crossing a credential or group boundary',()=>{
  const source=fs.readFileSync('public/app.js','utf8')
  const token='dt1_saved',second='dt1_other'
  const route=(id,token,extra={})=>({id,token,url:'http://'+id,computer:'original',group:'old',pairing:{id},...extra})
  const state={server:'http://one',token,servers:[
    route('one',token),route('two',second),route('two',second,{url:'https://relay',group:'relay'}),
    route('two','another'),route('two',second,{treeOwner:'other-tree'})]}
  let saved=0
  const load=Function('state','currentServerEntry','serverToken','saveServers','renderServers',
    source.slice(source.indexOf('function importPersonalTree('),source.indexOf('async function selectPersonalHost('))+';return importPersonalTree')
  const apply=load(state,()=>state.servers[0],s=>s.token,()=>saved++,()=>{})
  apply({account:'tree',host:'one',hosts:[{id:'one',name:'主机一',autoName:false},{id:'two',token:second,name:'开发笔记本',autoName:false}]})
  assert.deepEqual(state.servers.map(s=>s.computer),['主机一','开发笔记本','开发笔记本','original','original'])
  assert.deepEqual(state.servers.map(s=>s.group),['old','old','relay','old','old'])
  assert.equal(saved,1)
  assert.equal(hosts(state,scope)[1].name,'开发笔记本')
})

test('overview keeps equal conversation IDs separate, prioritizes pending and sorts by explicit opens',()=>{
  const all=[{key:'1'},{key:'2'}]
  const snapshots=new Map([
    ['1',{rows:[{id:'a',running:true,workspace:'local',updatedAt:10},{id:'b'},{id:'skip'}],pending:['a'],approvals:new Set(['a']),pinned:['a'],opened:[['b',2]]}],
    ['2',{rows:[{id:'a',running:true,workspace:'other',updatedAt:12},{id:'c'},{id:'d'}],pending:[],pinned:['c'],opened:[['d',4]]}]
  ])
  const result=summary(all,snapshots)
  assert.deepEqual(result.pending.map(s=>s.host.key),['1'])
  assert.deepEqual(result.running.map(s=>s.host.key),['2'])
  assert.deepEqual([result.pending[0].workspace,result.pending[0].updatedAt,result.pending[0].approval],['local',10,true])
  assert.deepEqual([result.running[0].workspace,result.running[0].updatedAt,result.running[0].approval],['other',12,false])
  assert.deepEqual(result.pinned.map(s=>s.id),['c'])
  assert.deepEqual(result.recent.map(s=>s.id),['d','b'])
})
test('upgrade plan is scoped to earlier connections, groups by host ID and never persists secrets',()=>{
  const plan=servers=>global.DshDeviceHub.upgradePlan({servers},hosts({servers},scope))
  const old={url:'http://one',token:'old-secret',computer:'Desk',pairing:{id:'a'}}
  const relay={...old,url:'https://relay',token:'another-secret'}
  const unknown={url:'http://old',token:'old-secret',note:'Desk'}
  assert.equal(plan([]),null)
  assert.equal(plan([{...old,token:'dt1_device.token'},unknown]),null)
  assert.equal(plan([{...old,treeOwner:'tree'}]),null)
  assert.deepEqual(plan([unknown]),{computers:[],unknown:1})
  const saved=[old,relay,unknown,{...old,pairing:{id:'b'}}]
  const before=structuredClone(saved)
  assert.deepEqual(plan(saved),{computers:[{id:'a',name:'Desk',routes:2},{id:'b',name:'Desk (2)',routes:1}],unknown:1})
  assert.deepEqual(saved,before)
})
test('upgrade prefers the verified computer, respects manual choices and leaves unknown routes separate',()=>{
  const {upgradeSelection}=global.DshDeviceHub
  const both={computers:[{id:'a'},{id:'b'}],unknown:1}
  assert.equal(upgradeSelection(both,'b'),'b')
  assert.equal(upgradeSelection(both,'b','a'),'a')
  assert.equal(upgradeSelection(both,'b',''),'')
  assert.equal(upgradeSelection(both,'offline'),null)
  assert.equal(upgradeSelection({computers:[{id:'a'}],unknown:1},''),null)
  assert.equal(upgradeSelection({computers:[{id:'a'}],unknown:0},''),'a')
})
test('resume uses only the exact LAN origin and an existing controller token',()=>{
  const {resumeRoute}=global.DshDeviceHub
  const host='1'.repeat(32),device='2'.repeat(32)
  const entry={url:'http://192.168.1.4:8787',pairing:{id:host,source:'qr',excluded:['10.0.0.5']}}
  const result={host,device,role:'limited',token:'dt1_'+device+'.'+'a'.repeat(43)}
  const q=new URL(resumeRoute(result,host,entry)).searchParams
  assert.deepEqual(q.getAll('server'),[entry.url])
  assert.equal(q.get('token'),result.token)
  assert.equal(q.get('exclude'),'10.0.0.5')
  for(const patch of [{device:host},{host:device},{role:''},{token:'legacy'}])
    assert.equal(resumeRoute({...result,...patch},host,entry),undefined)
  for(const url of ['http://10.0.0.3.example.org','https://relay.example.org','http://10.0.0.4/redirect','http://203.0.113.8'])
    assert.equal(resumeRoute(result,host,{...entry,url}),undefined)
  assert.equal(resumeRoute(result,host,{...entry,pairing:{id:host,source:'relay'}}),undefined)
})

test('adding a PC from a legacy route cannot silently split an existing tree',()=>{
  const {pairMode}=global.DshDeviceHub
  const state={servers:[{token:'legacy',pairing:{id:'other'}}]}
  assert.equal(pairMode(state,null,'other'),'pair')
  state.servers.push({token:'dt1_device.token',pairing:{id:'home'}})
  assert.equal(pairMode(state,null,'other'),'separate')
  assert.equal(pairMode(state,null,'home'),'pair')
  const current={device:'phone',hosts:[{id:'home'}],devices:[{id:'phone',role:'personal'}]}
  assert.equal(pairMode(state,current,'other'),'separate')
  current.devices[0].role='manager'
  assert.equal(pairMode(state,current,'other'),'join')
  assert.equal(pairMode(state,current,'home'),'pair')
})
test('mobile workflow ships the device view without the guided overlay',()=>{
  const html=fs.readFileSync('public/index.html','utf8')
  assert.match(html,/data-view="view-devices"/)
  assert.match(html,/id="pair-progress"/)
  assert.doesNotMatch(html,/onboarding\.(js|css)/)
  assert.doesNotMatch(fs.readFileSync('public/app.js','utf8'),/DshOnboarding/)
})

test('主设备按已保存编号初始化，改名、换地址与切换连接不会更换主设备，删除最后一路才递补',()=>{
  const hub=global.DshDeviceHub
  const pc=(id,url)=>({pairing:{id},url,token:id})
  const state={servers:[pc('b','https://b'),pc('a','https://a'),pc('b','https://relay')],hostNumbers:{a:1,b:2},
    server:'https://b',token:'b',primaryHostId:'gone'}
  const preferred=()=>hub.hosts(state,scope).filter(h=>h.primary).map(h=>h.id)
  assert.deepEqual(preferred(),['a'])
  assert.equal(hub.setPrimary(state,'unknown',assert.fail),false)
  assert.equal(hub.setPrimary(state,'b',()=>false),false)
  assert.equal(state.primaryHostId,'gone')
  assert.equal(hub.setPrimary(state,'b',()=>true),true)
  state.hostAliases={b:'书房'}
  state.server='https://a';state.token='a'
  state.servers.shift()
  assert.deepEqual(preferred(),['b'])
  state.servers.pop()
  assert.deepEqual(preferred(),['a'])
  assert.equal(hub.primaryId({},'a'),'')
})

test('手机连接摘要只展示安全的地址和当前主机的有效授权',()=>{
  const {routeAddress,accessFor}=global.DshDeviceHub
  assert.deepEqual(routeAddress('https://name:secret@[::1]/?q=pin#grant'),{address:'[::1]',port:'443',detail:'[::1] · 443'})
  assert.equal(routeAddress('file:///private'),null)
  const data={hosts:[{id:'a'},{id:'b'}],device:'one',devices:[
    {id:'one',role:'manager'},{id:'two',role:'personal'},{id:'three',role:'limited',scope:'a'},
    {id:'four',role:'limited',scope:'b'},{id:'five',role:'personal',roleSuspended:true}
  ]}
  assert.equal(accessFor(data,'unknown'),null)
  assert.deepEqual(accessFor(data,'a').devices.map(d=>d.id),['one','two','three'])
  data.device='four'
  assert.equal(accessFor(data,'a'),null)
  assert.equal(accessFor(data,'b').devices,null)
  data.device='five'
  assert.equal(accessFor(data,'a'),null)
})

function phoneBook(){
  const source=fs.readFileSync('public/app.js','utf8')
  const a='a'.repeat(32),b='b'.repeat(32)
  const route=(id,host,group,token,origin)=>({
    id,group,token,url:'https://'+id,pairing:{id:host,excluded:[],source:origin?'relay':'qr'},
    ...(origin?{cacheRelayOrigin:origin,cacheRelayPin:'7'.repeat(64)}:{})
  })
  const state={server:'https://lan',token:'alpha',activeGroup:'默认',groups:['默认','extra'],
    groupActive:{'默认':'lan',extra:'peer'},autoSelect:{},hostAliases:{[a]:'家里',[b]:'公司'},primaryHostId:a,
    servers:[route('lan',a,'默认','alpha'),route('cloud',a,'extra','alpha','https://cloud'),
      route('shared',a,'extra','old','https://shared'),route('peer',b,'extra','beta','https://shared')]}
  const saved=new Map([['token',state.token]]),cleared=[],forgotten=[],probes=[]
  const noop=()=>{}
  const api={state,saved,a,b,cleared,forgotten,probes,confirm:()=>true,pairedGuard:null,
    DshSessionCache:require('../public/session-cache.js'),
    DshDeviceHub:{...global.DshDeviceHub,refresh:noop,forgetScope:key=>forgotten.push(key),reconnect:noop},
    LS:{get:(k,f)=>saved.get(k)??f,del:k=>saved.delete(k),set:(k,v)=>saved.set(k,v)},
    window:{NativeE2ee:{remove:origin=>cleared.push(origin)}},
    activeServers:()=>state.servers.filter(s=>s.group===state.activeGroup),ensureGroup:noop,
    personalHostScope:scope,personalComputers:()=>hosts(state,scope),
    serverToken:s=>s.token,normalizedServerToken:t=>t,selectFastestServer:noop,
    captureConnection:()=>{const {token,server}=state;return {valid:()=>token===state.token&&server===state.server}},
    pingServer:async(url,token,pairing,info)=>{probes.push([url,token,pairing.id,info.verifyHost]);return 10},
    openStreams:noop,refreshHostDescription:noop,schedulePairedRefresh:noop,
    t:key=>key,I18N:{lang:'en'},toast:noop,updateConn:noop,resetFsForServer:noop,syncBgConfig:noop,renderServers:noop}
  const part=(start,end)=>source.slice(source.indexOf('function '+start+'('),source.indexOf(end,source.indexOf('function '+start+'(')))
  require('node:vm').runInNewContext(part('currentServerEntry','function setCurrentAccessToken')+
    part('loadServers','function serverCandidates')+part('changePhoneConnection','async function clearWorkflowData')+
    'async '+part('selectPersonalHost','function offlineHistoryScopes'),api)
  api.DshDeviceHub.reconnect=automatic=>{
    const target=api.DshDeviceHub.resumeTarget(state,api.personalComputers(),automatic)
    if(target)api.switching=api.selectPersonalHost(target,()=>true)
    return !!target
  }
  return api
}

test('临时断开二次确认，持久保留地址、凭据和选择，重启时保持断开',()=>{
  const api=phoneBook(),{state,saved}=api
  api.confirm=()=>false
  assert.equal(api.changePhoneConnection(),false)
  assert.equal(state.token,'alpha')
  api.confirm=()=>true
  assert.ok(api.changePhoneConnection())
  assert.equal(saved.has('token'),false)
  api.loadServers()
  assert.equal(state.token,'')
  assert.equal(state.pausedRouteId,'lan')
  assert.deepEqual(Array.from(state.servers,s=>s.token),['alpha','alpha','old','beta'])
  assert.equal(state.groupActive['默认'],'lan')
  assert.deepEqual(api.cleared,[])
})

test('移除当前电脑只清理其独占配对，验证剩余电脑并跨组接续，重启保持选择',async()=>{
  const api=phoneBook(),{state,a,b}=api
  const host=api.personalComputers()[0],before=structuredClone(state)
  assert.equal(api.changePhoneConnection({...host,routes:host.routes.slice(1)}),false)
  api.confirm=()=>false
  assert.equal(api.changePhoneConnection(host),false)
  api.confirm=()=>true
  const save=api.LS.set
  api.LS.set=()=>false
  assert.equal(api.changePhoneConnection(host),false)
  assert.deepEqual(JSON.parse(JSON.stringify(state)),before)
  assert.deepEqual(api.cleared,[])
  assert.deepEqual(api.forgotten,[])
  api.LS.set=save
  assert.ok(api.changePhoneConnection(host))
  assert.equal(state.token,'')
  const pending=JSON.parse(api.saved.get('servers-v2'))
  assert.equal(pending.pausedRouteId,'')
  assert.equal(pending.resumeHostId,b)
  assert.ok(await api.switching)
  assert.deepEqual(api.probes,[['https://peer','beta',b,true]])
  assert.equal(state.activeGroup,'extra')
  api.loadServers()
  assert.equal(state.token,'beta')
  assert.equal(state.server,'https://peer')
  assert.equal(state.resumeHostId,'')
  assert.equal(JSON.parse(api.saved.get('servers-v2')).activeHostId,b)
  assert.deepEqual(Array.from(state.servers,s=>s.id),['peer'])
  assert.equal(state.primaryHostId,b)
  assert.equal(state.hostAliases[b],'公司')
  assert.deepEqual(Array.from(state.removedLocalHosts),[a])
  assert.equal(state.groupActive.extra,'peer')
  assert.deepEqual(api.cleared,['https://cloud'])
  assert.deepEqual(new Set(api.forgotten),new Set([scope(a,'alpha'),scope(a,'old')]))
})

test('移除非当前主机不打断现有连接或共用的中转',()=>{
  const api=phoneBook()
  assert.ok(api.changePhoneConnection(api.personalComputers()[1]))
  api.loadServers()
  assert.equal(api.state.token,'alpha')
  assert.equal(api.state.server,'https://lan')
  assert.deepEqual(api.cleared,[])
  assert.deepEqual(api.probes,[])
})

test('rc.24/25 已移除的暂停地址可恢复，普通断开、授权冲突或多主机不擅自切换',async()=>{
  for(const scenario of ['removed','disconnected','pause','two keys','two hosts']){
    const api=phoneBook(),{state,a,b,saved}=api
    const peer=state.servers.at(-1),servers=[peer]
    if(scenario.startsWith('two'))servers.push({...peer,id:'other',token:'different',url:'https://other',
      pairing:{...peer.pairing,id:scenario==='two keys'?b:'c'.repeat(32)}})
    saved.set('servers-v2',JSON.stringify({...state,servers,removedLocalHosts:[a],disconnected:true,
      pausedRouteId:scenario==='disconnected'?'':scenario==='pause'?peer.id:'lan'}))
    api.loadServers()
    assert.equal(api.DshDeviceHub.reconnect(true),scenario==='removed',scenario)
    if(scenario==='removed'){
      assert.ok(await api.switching)
      assert.equal(state.token,'beta')
      assert.equal(state.activeGroup,'extra')
    }else{
      assert.equal(state.token,'')
      assert.deepEqual(api.probes,[])
      assert.equal(api.DshDeviceHub.reconnect(false),scenario!=='two hosts')
      if(api.switching)assert.ok(await api.switching)
    }
  }
})

test('暂停电脑后切到另一台，暂停按主机保留；再次移除当前电脑不会唤醒它',async()=>{
  const api=phoneBook(),{state,a,b}=api
  api.changePhoneConnection()
  assert.ok(await api.selectPersonalHost(api.personalComputers().find(h=>h.id===b),()=>true))
  api.loadServers()
  assert.deepEqual(Array.from(state.pausedHostIds),[a])
  assert.equal(state.pausedRouteId,'')
  assert.equal(api.personalComputers().find(h=>h.id===a).paused,true)
  assert.ok(api.changePhoneConnection(api.personalComputers().find(h=>h.id===b)))
  assert.equal(api.switching,undefined)
  assert.equal(state.token,'')
  assert.equal(api.DshDeviceHub.reconnect(false),true)
  assert.ok(await api.switching)
  assert.equal(state.token,'alpha')
  assert.equal(state.pausedHostIds.length,0)
})

test('三台电脑移除一台后保留两台选择，旧的探测结果不得覆盖后一次选择',async()=>{
  const api=phoneBook(),{state,b}=api
  const peer=state.servers.at(-1),c='c'.repeat(32)
  state.servers.push({...peer,id:'third',token:'gamma',url:'https://third',pairing:{...peer.pairing,id:c}})
  api.changePhoneConnection(api.personalComputers()[0])
  assert.equal(api.switching,undefined)
  assert.equal(api.DshDeviceHub.reconnect(false),false)
  let finish
  api.pingServer=url=>url===peer.url?new Promise(resolve=>{finish=resolve}):Promise.resolve(8)
  const pick=id=>api.selectPersonalHost(api.personalComputers().find(h=>h.id===id),()=>true)
  const first=pick(b)
  assert.ok(await pick(c))
  finish(3)
  assert.equal(await first,false)
  api.loadServers()
  assert.equal(state.token,'gamma')
})

test('接续失败不复活被移除主机，手动重试只用剩余主机；保存失败不触碰原连接',async()=>{
  const api=phoneBook(),{state,saved,a,b}=api
  api.saveServers()
  const raw=saved.get('servers-v2'),host=api.personalComputers()[1]
  let resets=0
  api.resetFsForServer=()=>{resets++}
  saved.set('servers-v2',raw+' ')
  assert.equal(await api.selectPersonalHost(host,()=>true),false)
  assert.equal(state.token,'alpha')
  assert.equal(resets,0)
  saved.set('servers-v2',raw)
  const ping=api.pingServer
  api.pingServer=async(url,token,p,info)=>{info.denied=true;return 1}
  api.changePhoneConnection(api.personalComputers()[0])
  assert.equal(await api.switching,false)
  assert.equal(state.token,'')
  assert.equal(state.resumeHostId,b)
  api.pingServer=ping
  api.DshDeviceHub.reconnect(false)
  assert.ok(await api.switching)
  assert.equal(state.token,'beta')
  assert.deepEqual(Array.from(state.removedLocalHosts),[a])
})
