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
test('native receiver restores enabled settings at foreground entry and hands off before WebView pause',()=>{
 const activity=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/MainActivity.java'),'utf8'),service=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/RemotePollService.java'),'utf8')
 assert.match(activity,/public void onStart\(\)[\s\S]*?RemotePollService.restoreIfEnabled/)
 assert.match(activity,/public void onPause\(\)[\s\S]*?RemotePollService.restoreIfEnabled[\s\S]*?super.onPause/)
 assert.match(service,/getBoolean\(KEY_LOGIN_EXPIRED, false\)/);assert.match(service,/onTimeout\(int startId, int foregroundServiceType\)/)
 assert.match(service,/if \(stopped \|\| pollGeneration != generation \|\| !prefs\.getBoolean\(KEY_ENABLED/)
 assert.match(service,/pending=1/, 'incremental polls request the narrow pending replay')
})

test('background message summary is discarded with the receiver and after a host or credential switch',()=>{
  const service=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/RemotePollService.java'),'utf8')
  assert.match(service,/KEY_SUMMARY_IDENTITY/,'summary owner is persisted')
  assert.match(service,/synchronized \(summaryLock\) \{[\s\S]{0,160}?if \(stopped\) return[\s\S]{0,600}?notify\(EVENT_NOTIFICATION_ID/,'summary posts and teardown share one short lock')
  assert.match(service,/private void clearEventNotification\(\)\s*\{[\s\S]{0,340}?cancel\(EVENT_NOTIFICATION_ID\)[\s\S]{0,220}?remove\(KEY_SUMMARY_IDENTITY\)/,'clearing cancels the fixed notification and drops its owner')
  assert.match(service,/public void onDestroy\(\)[\s\S]{0,700}?clearEventNotification\(\);/,'stopping the receiver clears its summary')
  assert.match(service,/String summaryOwner = prefs\.getString\(KEY_SUMMARY_IDENTITY, ""\);[\s\S]{0,220}?clearEventNotification\(\)/,'a previous identity summary is cleared before polling the new host')
  assert.match(service,/showEventNotification\(newCount, summaryIdentity\)/,'new messages still post the aggregate summary')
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
