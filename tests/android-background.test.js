'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8')
test('background startup failures are reported instead of claiming the receiver is running',()=>{
 const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,{checked:true,value:'0.5',options:[],textContent:'',classList:{toggle(){},add(){}},removeAttribute(){}});return nodes.get(id)}
 const c=vm.createContext({$:get,state:{server:'http://fixture',token:'fixture'},location:{origin:'http://fixture'},CLIENT_ID:'test',window:{NativeBackground:{saveBackgroundConfig:()=>false,getBackgroundConfig:()=>JSON.stringify({enabled:true,serviceRunning:false,serviceState:'start-failed',notifyTaskDone:true})}},I18N:{lang:'zh'},t:k=>k,syncCustomSelect(){}})
 vm.runInContext(source.slice(source.indexOf('function bgBridge()'),source.indexOf('/* ---------------- 预设提示词')),c)
 assert.equal(c.saveBgConfig(true),false);c.applyBgConfigFromNative();assert.match(get('bg-auth-status').textContent,/未运行|start-failed/)
 c.window.NativeBackground.getBackgroundConfig=()=>JSON.stringify({enabled:true,loginExpired:true});c.applyBgConfigFromNative();assert.equal(get('bg-auth-status').textContent,'settings.bgAuthFailed')
})
test('startup restores all receiver switches without querying notification diagnostics',()=>{
 const nodes=new Map(),calls=[]
 const get=id=>{
   if(!nodes.has(id))nodes.set(id,{checked:false,value:'',options:[{value:'0.5'}],textContent:'untouched',classList:{toggle(){}},removeAttribute(){}})
   return nodes.get(id)
 }
 const prefs={enabled:true,notifyTaskDone:false,notifyInbox:true,intervalMin:0.5,serviceRunning:true}
 const bridge={
   getBackgroundPreferences(){calls.push('preferences');return JSON.stringify(prefs)},
   getBackgroundConfig(){calls.push('diagnostics');return JSON.stringify({...prefs,notificationsEnabled:true})}
 }
 const c=vm.createContext({$:get,window:{NativeBackground:bridge},I18N:{lang:'en'},t:k=>k})
 vm.runInContext(source.slice(source.indexOf('function bgBridge()'),source.indexOf('function backgroundHostRoutes(')),c)
 get('opt-task-done').checked=true
 c.applyBgConfigFromNative(true)
 assert.deepEqual(calls,['preferences'])
 assert.equal(get('opt-bg-poll').checked,true)
 assert.equal(get('opt-inbox-notify').checked,true)
 assert.equal(get('opt-task-done').checked,false)
 assert.equal(get('bg-interval').value,'0.5')
 assert.equal(get('notify-permission').textContent,'untouched')
 assert.equal(get('notify-check-status').textContent,'untouched')
 c.applyBgConfigFromNative()
 assert.equal(get('notify-permission').textContent,'settings.notifyAllowed')
 assert.match(get('notify-check-status').textContent,/System /)
 delete bridge.getBackgroundPreferences
 c.applyBgConfigFromNative(true)
 assert.deepEqual(calls,['preferences','diagnostics','diagnostics'])
 assert.match(source,/applyBgConfigFromNative\(true\)\s+\$\('opt-bg-poll'\)/)
 assert.match(source,/if \(name === 'notify'\) applyBgConfigFromNative\(\)/)
})
test('native receiver restores enabled settings at foreground entry and hands off before WebView pause',()=>{
 const activity=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/MainActivity.java'),'utf8'),service=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/RemotePollService.java'),'utf8')
 const start=activity.slice(activity.indexOf('public void onStart()'),activity.indexOf('private void restoreBackgroundServices()'))
 const restore=activity.slice(activity.indexOf('private void restoreBackgroundServices()'),activity.indexOf('private final class FirstNavigation'))
 const pause=activity.slice(activity.indexOf('public void onPause()'),activity.indexOf('public void onStop()'))
 assert.match(start,/if \(firstResume && bridge != null && !bridge\.getWebView\(\)\.willNotDraw\(\)\)[\s\S]*?else \{\s*restoreBackgroundServices\(\);/)
 assert.match(restore,/RemotePollService\.restoreIfEnabled\(this, false\);\s*PeakReminderService\.restoreIfEnabled\(this, false\);/)
 assert.match(pause,/if \(firstNavigation != null\) firstNavigation\.cancel\(\);[\s\S]*restoreBackgroundServices\(\);\s*super\.onPause\(\);/)
 assert.match(service,/getBoolean\(KEY_LOGIN_EXPIRED, false\)/);assert.match(service,/onTimeout\(int startId, int foregroundServiceType\)/)
 assert.match(service,/if \(stopped \|\| pollGeneration != generation \|\| !prefs\.getBoolean\(KEY_ENABLED/)
 assert.match(service,/pending=1/, 'incremental polls request the narrow pending replay')
})

test('first navigation releases drawing and both services on start, errors or timeout',()=>{
 const activity=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/MainActivity.java'),'utf8')
 const startup=activity.slice(activity.indexOf('public void onStart()'),activity.indexOf('public void onResume()'))
 assert.match(startup,/bridge\.addWebViewListener\(firstNavigation\);\s*bridge\.getWebView\(\)\.setWillNotDraw\(true\);\s*main\.postDelayed\(firstNavigation, 100\);/)
 for(const event of ['onPageStarted','onReceivedError','onReceivedHttpError']){
   assert.ok(startup.includes(event+'(WebView view) { main.post(this); }'),'defer listener removal until '+event+' returns')
 }
 assert.match(startup,/if \(firstNavigation != this\) return;\s*cancel\(\);\s*restoreBackgroundServices\(\);/)
 assert.match(startup,/firstNavigation = null;\s*main\.removeCallbacks\(this\);\s*bridge\.removeWebViewListener\(this\);[\s\S]*web\.setWillNotDraw\(false\);\s*web\.invalidate\(\);/)
 assert.match(activity,/public void onDestroy\(\) \{\s*if \(firstNavigation != null\) firstNavigation\.cancel\(\);/)
 assert.match(activity,/if \(firstNavigation == null && getBridge\(\) != null\) \{\s*getBridge\(\)\.getWebView\(\)\.evaluateJavascript\(\s*"window\.dispatchEvent\(new Event\('dshremote:resume'\)/)
})

test('background summaries are tagged per host and canceled on removal and receiver shutdown',()=>{
  const service=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/RemotePollService.java'),'utf8')
  assert.match(service,/notify\(owner.key, EVENT_NOTIFICATION_ID, notification\)/,'summaries cannot replace another host')
  assert.match(service,/if \(!enabled \|\| !next.hosts.containsKey\(identity\)\) clearSummary\(identity\)/)
  assert.match(service,/private void clearSummary\([\s\S]{0,300}?cancel\(identity, EVENT_NOTIFICATION_ID\)/)
  assert.match(service,/private void clearEventNotification\(\)[\s\S]{0,330}?cancel\(EVENT_NOTIFICATION_ID\)[\s\S]{0,350}?cancel\(row\.getTag\(\), EVENT_NOTIFICATION_ID\)/,'clear both legacy and tagged summaries')
  assert.match(service,/public void onDestroy\(\)[\s\S]{0,700}?clearEventNotification\(\);/,'stopping the receiver clears its summaries')
  assert.match(service,/listener\.cancelled \|\| listeners\.get\(owner\.key\) != listener/,'reject a response belonging to a removed or replaced listener')
})

test('overlapping Android foreground events request exactly one recovery and preserve poll cursors', () => {
  const document = { hidden: false }, timers = new Map()
  const state = { token: 'fixture', pollSeq: { mux: 7, host: 13, muxEpoch: 'previous' } }
  let resumptions = 0, suspensions = 0, historyReads = 0, opens = 0, nextId = 0
  const realtime = { suspend() { suspensions++ }, resume() { resumptions++ } }
  const c = vm.createContext({
    document, state, navigator: { onLine: true }, Date,
    realtimeWasHidden: false, recoveryPending: null, lastRealtimeRecovery: 0, realtimeStreams: realtime,
    connectionHealthMonitor: null, wsTicketPromise: Promise.resolve(), wsTicketConnection: {},
    getRealtimeStreams: () => realtime, openStreams: () => { opens++ }, updateConn() {},
    recoverSessionHistory: () => { historyReads++ },
    setTimeout(fn) { const id = ++nextId; timers.set(id, fn); return id },
    clearTimeout(id) { timers.delete(id) }
  })
  const start = source.indexOf('function markRealtimeBackgrounded()')
  vm.runInContext(source.slice(start, source.indexOf("window.addEventListener('offline'", start)), c)
  document.hidden = true
  c.markRealtimeBackgrounded()
  c.markRealtimeBackgrounded()
  c.recoverRealtime()
  assert.equal(suspensions, 1)
  assert.equal(timers.size, 0)
  document.hidden = false
  c.recoverRealtime()
  c.recoverRealtime()
  assert.equal(timers.size, 1)
  timers.get(1)()
  c.recoverRealtime()
  assert.equal(nextId, 1)
  assert.equal(resumptions, 1)
  assert.equal(opens, 1)
  assert.equal(historyReads, 1)
  assert.equal(c.wsTicketPromise, null)
  assert.deepEqual(state.pollSeq, { mux: 7, host: 13, muxEpoch: 'previous' })
  assert.match(source, /if \(isActive\) onResume\(\)/)
  assert.match(source, /window.addEventListener\('pageshow', onResume\)/)
})

test('foreground fallback polling resolves a delivered batch before its baseline and requests',async()=>{
 const calls=[],frame=(type,id)=>({rpcId:id,payload:{type,approvalId:id,sessionId:'S'}})
 const baseline=frame('approval/requested','closed'),requested=frame('approval/requested','closed'),resolved=frame('approval/resolved','closed')
 const bridge={handlePendingEvent:(_base,_token,json,enabled)=>calls.push({frame:JSON.parse(json),enabled})}
 const states=[]
 const c=vm.createContext({state:{streamMode:'poll',token:'fixture',pollSeq:{mux:10}},CAP:null,AbortSignal,URLSearchParams,
  window:{NativeBackground:bridge,DshNetwork:require('../public/network.js')},captureConnection:()=>({valid:()=>true}), connectionHeaders:()=>({}),eventPollUrl:()=>'/api/events.poll',bgBase:()=> 'http://fixture',
  getRealtimeStreams:()=>({isPolling:()=>true,pollResult:(_kind,ready)=>states.push(ready)}),getConnectionMonitor:()=>({observeAuth(){}}),
  fetch:async()=>({ok:true,status:200,json:async()=>({latestSeq:13,baseline:[baseline],events:[{seq:5,event:frame('approval/resolved','old')},{seq:11,event:requested},{seq:12,event:resolved},{seq:13,event:frame('approval/requested','open')}]})}),
  onMuxFrame:value=>bridge.handlePendingEvent('http://fixture','fixture',JSON.stringify(value),true),onHostFrame(){},renderPending(){},scheduleRefresh(){},updateConn(){}})
 const start=source.indexOf('async function pollKind('),end=source.indexOf('\n}',start)+2
 vm.runInContext(source.slice(start,end),c);await c.pollKind('mux')
 assert.equal(calls[0].frame.payload.type,'approval/resolved');assert.equal(calls[0].frame.payload.approvalId,'closed');assert.equal(calls[0].enabled,false)
 assert.equal(calls.some(value=>value.frame.payload.approvalId==='old'),false,'ignore resolutions below the active cursor')
 assert.equal(calls[1].frame.payload.type,'approval/requested');assert.equal(c.state.pollSeq.mux,13)
 assert.deepEqual(states,[true])
})
