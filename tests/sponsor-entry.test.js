'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
test('sponsorship entry is visible without a cloud probe, reuses one route and updates language without duplicates',()=>{
 const node=()=>({children:[],events:{},append(...children){this.children.push(...children)},addEventListener(name,fn){this.events[name]=fn}}),donation=node(),relay=node(),root={I18N:{lang:'zh'}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/sponsor-entry.js'),'utf8'),{window:root,document:{createElement:node,querySelector:()=>null,querySelectorAll:()=>[donation]},fetch(){assert.fail('Entry discovery must not depend on a network request')}})
 root.DshSponsor.mount(relay);root.DshSponsor.mount(relay)
 assert.equal(relay.children.length,1);assert.equal(donation.children.length,1)
 const [link,note]=relay.children[0].children
 assert.equal(link.href,root.DshSponsor.applicationUrl);assert.equal(link.href,'https://relay-pilot.blankalwaysgoeson.site/sponsor/')
 assert.match(link.textContent,/开通、查询与续费/);assert.match(note.textContent,/5 元.*3 台主机.*流量不限/)
 assert.equal(link.target,'_blank');assert.equal(link.rel,'noopener noreferrer')
 link.events.click({preventDefault(){assert.fail('Web fallback should follow the link')}})
 root.I18N.lang='en';root.DshSponsor.mount(relay)
 assert.match(link.textContent,/Apply, check status or renew/);assert.equal(relay.children.length,1)
})

test('shared relay links enter the App settings hub; only its application action opens the portal',()=>{
 let entries=0, launches=0, management=0, prevented=false
 const node=()=>({children:[],events:{},append(...children){this.children.push(...children)},addEventListener(name,fn){this.events[name]=fn}})
 const donation=node(), root={NativeBackground:{openCloudRelay(){launches++},openCloudRelayManagement(){management++}}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/sponsor-entry.js'),'utf8'),{window:root,document:{createElement:node,querySelectorAll:()=>[donation]}})
 root.DshSponsor.setInAppEntry(()=>entries++)
 donation.children[0].children[0].events.click({preventDefault(){prevented=true}})
 assert.equal(prevented,true)
 assert.equal(entries,1)
 assert.equal(launches,0)
 assert.equal(root.DshSponsor.openPortal(),true)
 assert.equal(root.DshSponsor.openPortal(true),true)
 assert.equal(launches,1)
 assert.equal(management,1)
 const page=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8')
 assert.match(page,/data-settings-group="cloud-relay"/)
 assert.match(page,/<div id="settings-page-cloud-relay"[\s\S]*?<div id="relay-settings"><\/div>\s*<\/div>\s*<div id="settings-page-servers"/)
 const manifest=fs.readFileSync(path.join(__dirname,'../android/app/src/main/AndroidManifest.xml'),'utf8')
 assert.match(manifest,/<activity\s+android:name="\.CloudRelayActivity"\s+android:exported="false"/)
 const activity=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/MainActivity.java'),'utf8')
 assert.match(activity,/addJavascriptInterface\(backgroundBridge, "NativeBackground"\)/)
 assert.match(activity,/@JavascriptInterface\s+public void openCloudRelay\(\)/)
})

test('Android opens its own applicant assets under the original credential origin and limits service requests',()=>{
 const root=path.join(__dirname,'../android/app')
 const build=fs.readFileSync(path.join(root,'build.gradle'),'utf8')
 const activity=fs.readFileSync(path.join(root,'src/main/java/com/dshremote/app/CloudRelayActivity.java'),'utf8')
 assert.match(build,/include 'index.html', 'style.css', 'portal.js'/)
 assert.match(build,/preBuild\.dependsOn\(bundleRelayApplicant\)/)
 assert.match(activity,/!PORTAL.getEncodedAuthority\(\).equals\(uri.getEncodedAuthority\(\)\)/)
 assert.ok(activity.includes('!request.isForMainFrame() && uri.getEncodedPath().startsWith("/sponsor/api/")'))
 assert.ok(activity.includes('isPortal(uri)) return applicantAsset("index.html"'))
 assert.ok(activity.includes('getAssets().open("relay-service/" + file)'))
 assert.ok(activity.includes('"renew".equals(orderAction) || "add-packs".equals(orderAction)'))
 assert.match(activity,/script-src 'self'; style-src 'self'; connect-src 'self'/)
})
test('Android activation handoff is origin scoped and exposes only a read-once activation to the main page', () => {
 const root=path.join(__dirname,'../android/app/src/main/java/com/dshremote/app')
 const portal=fs.readFileSync(path.join(root,'CloudRelayActivity.java'),'utf8')
 const main=fs.readFileSync(path.join(root,'MainActivity.java'),'utf8')
 assert.match(portal,/createWebMessageChannel\(\)/)
 assert.match(portal,/postWebMessage\(new WebMessage\("dsh-relay-activation-port".*PORTAL_ORIGIN\)/)
 assert.match(portal,/port != activationPort[\s\S]{0,170}!isPortal\(Uri\.parse\(view\.getUrl\(\)\)\)/)
 assert.doesNotMatch(portal,/addJavascriptInterface/)
 assert.match(main,/takeCloudRelayActivation\(\) \{ return pendingRelayActivation\.getAndSet\(null\); \}/)
})

test('registration probe exports a bounded inbox count and verified renewal details',async()=>{
 const java=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/CloudRelayRegistration.java'),'utf8')
 const source=/READ_STATUS = """([\s\S]*?)""";/.exec(java)[1]
 const id='R1122334455667788',token='a'.repeat(43)
 for(const [stored,result,expected] of [
  [null,null,{status:'none',unread:-1}],['malformed',null,{status:'unavailable',unread:-1}],
  [JSON.stringify({id,token}),{id,status:'submitted',email:'person@example.test',unreadMessages:3},{status:'submitted',unread:3}],
  [JSON.stringify({id,token}),{id,status:'expired',renewable:true,unreadMessages:999},{status:'renewable',unread:50}],
  [JSON.stringify({id,token}),{id,status:'expired',serverTime:10,expiresAt:5,serviceExpiresAt:20,orderOptions:{addPacks:1},email:'person@example.test'},
   {status:'approved',unread:0,expiresAt:20,addon:true}],
  [JSON.stringify({id,token}),{id:'different',status:'approved',unreadMessages:2},{status:'unavailable',unread:-1}],
  [JSON.stringify({id,token}),null,{status:'unavailable',unread:-1}]
 ]){
  const window={}
  vm.runInNewContext(source,{window,localStorage:{getItem(){return stored}},fetch:async(url,options)=>{
   assert.equal(url,'/sponsor/api/applications/'+id)
   assert.equal(options.headers.authorization,'Bearer '+token)
   assert.equal(options.redirect,'error')
   return {ok:!!result,json:async()=>result}
  }})
  await new Promise(setImmediate)
  assert.deepEqual(JSON.parse(JSON.stringify(window)),{dshRegistrationProbe:expected})
 }
 const inbox={id:'R9988776655443322',token:'b'.repeat(43)},lookups=[],window={}
 vm.runInNewContext(source,{window,localStorage:{getItem(){return JSON.stringify({id,token,inbox})}},fetch:async(url,options)=>{
  lookups.push([url,options.headers.authorization])
  return url.endsWith(inbox.id)?{ok:true,json:async()=>({id:inbox.id,status:'expired',unreadMessages:4,email:'private@example.test'})}:{ok:false}
 }})
 await new Promise(setImmediate)
 assert.deepEqual(lookups,[['/sponsor/api/applications/'+id,'Bearer '+token],['/sponsor/api/applications/'+inbox.id,'Bearer '+inbox.token]])
 assert.deepEqual(JSON.parse(JSON.stringify(window)),{dshRegistrationProbe:{status:'unavailable',unread:4}})
 for(const stage of ['approved','submitted']){
  const parent={id:'R1234567890ABCDEF',token:'c'.repeat(43)}, window={}
  vm.runInNewContext(source,{window,localStorage:{getItem(){return JSON.stringify({id,token,parent,inbox})}},fetch:async(url,options)=>{
   const [record,order]=url.endsWith(parent.id)?[parent,{status:'approved',renewable:true,serviceExpiresAt:25}]
    :url.endsWith(inbox.id)?[inbox,{status:'expired',unreadMessages:4}]:[{id,token},{status:stage,order:{kind:'packs'},expiresAt:15}]
   assert.equal(options.headers.authorization,'Bearer '+record.token)
   return {ok:true,json:async()=>({id:record.id,...order})}
  }})
  await new Promise(setImmediate)
  assert.deepEqual(JSON.parse(JSON.stringify(window.dshRegistrationProbe)),{status:stage==='submitted'?'submitted':'renewable',unread:4,expiresAt:25})
 }
 const main=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/MainActivity.java'),'utf8')
 assert.match(main,/onResume\(\)[\s\S]*if \(firstResume && !returningFromPortal\) main\.postDelayed\(pollCloudRelay, 1000\);\s+else main\.post\(pollCloudRelay\);\s+firstResume = false;/)
 assert.match(main,/onPause\(\)[\s\S]*main\.removeCallbacks\(pollCloudRelay\)/)
})

test('portal reminder scopes hide credentials, detect expired drafts and reject identity changes while fetching',async()=>{
  const dir=path.join(__dirname,'../android/app/src/main/java/com/dshremote/app')
  const java=fs.readFileSync(path.join(dir,'CloudRelayRegistration.java'),'utf8')
  const source=/READ_STATUS = """([\s\S]*?)""";/.exec(java)[1]
  const id='R1122334455667788', token='a'.repeat(43), email='secret@example.test'
  const inbox={id:'R9988776655443322',token:'b'.repeat(43)}
  async function probe(status,change=false,overrides={}){
    let saved=JSON.stringify({id,token,inbox})
    const window={crypto:globalThis.crypto}
    vm.runInNewContext(source,{window,TextEncoder,localStorage:{getItem:()=>saved},fetch:async(url,options)=>{
      const current=url.endsWith(id)
      assert.equal(options.headers.authorization,'Bearer '+(current?token:inbox.token))
      assert.equal(options.redirect,'error')
      assert.equal(options.credentials,'omit')
      assert.equal(options.cache,'no-store')
      if(change)saved=null
      const body=current?{id,status,unreadMessages:53,lastOperatorMessageAt:321,...overrides}:
        {id:inbox.id,status:'approved',unreadMessages:2,lastOperatorMessageAt:123}
      return {ok:true,json:async()=>({...body,email,note:'confidential'})}
    }})
    for(let i=0;i<100&&window.dshRegistrationProbe==='loading';i++)await new Promise(resolve=>setTimeout(resolve,3))
    const output=JSON.stringify(window.dshRegistrationProbe)
    for(const value of [id,token,inbox.id,inbox.token,email,'confidential'])assert.ok(!output.includes(value))
    return JSON.parse(output)
  }
  const draft=await probe('draft')
  assert.equal(draft.reminder.orderUnread,50)
  assert.equal(draft.unread,2)
  assert.equal(draft.reminder.orderLatest,321)
  assert.equal(draft.reminder.inboxLatest,123)
  assert.match(draft.reminder.orderScope,/^[a-f0-9]{32}$/)
  assert.notEqual(draft.reminder.orderScope,draft.reminder.inboxScope)
  const expired=await probe('expired')
  assert.equal(expired.reminder.expiredDraft,true)
  assert.equal(expired.reminder.orderScope,draft.reminder.orderScope)
  assert.equal((await probe('expired',false,{approvedAt:5})).reminder.expiredDraft,false)
  assert.equal((await probe('expired',false,{submittedAt:5})).reminder.expiredDraft,false)
  assert.deepEqual(await probe('draft',true),{status:'unavailable',unread:-1})
  const portal=fs.readFileSync(path.join(dir,'CloudRelayActivity.java'),'utf8')
  assert.match(portal,/EXTRA_ORDER_INBOX, false\) \? "order-inbox"/)
  assert.match(java,/handler\.postDelayed\(\(\) -> finish\(view, "unavailable"\), 12000\)/)
})

test('the App requests an activation only for its own approved automatic checkout and reuses it',async()=>{
 const java=fs.readFileSync(path.join(__dirname,'../android/app/src/main/java/com/dshremote/app/CloudRelayRegistration.java'),'utf8')
 const source=/READ_STATUS = """([\s\S]*?)""";/.exec(java)[1]
 const id='R1122334455667788',token='a'.repeat(43),ticket='b'.repeat(32), posts=[]
 const file={type:'dsh-remote-relay-activation',version:1,code:'dsra_'+'c'.repeat(16)+'.'+'d'.repeat(43),expiresAt:Date.now()+60000}
 const storage=new Map([['dsh-relay-sponsor-application-v1',JSON.stringify({id,token,automaticTicket:ticket})]])
 async function read(requested,status){
  const window={dshRegistrationTicket:requested}
  vm.runInNewContext(source,{window,localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},fetch:async(url,options)=>{
   if(options.method==='POST'){
    assert.equal(url,'/sponsor/api/applications/'+id+'/activation');assert.equal(options.headers.authorization,'Bearer '+token)
    assert.equal(options.redirect,'error');posts.push(url);return {ok:true,json:async()=>file}
   }
   return {ok:true,json:async()=>({id,status})}
  }})
  await new Promise(setImmediate)
  return JSON.parse(JSON.stringify(window.dshRegistrationProbe))
 }
 assert.equal((await read('e'.repeat(32),'approved')).activation,undefined)
 assert.equal((await read(ticket,'submitted')).activation,undefined)
 assert.equal(posts.length,0)
 assert.deepEqual((await read(ticket,'approved')).activation,file)
 assert.deepEqual((await read(ticket,'approved')).activation,file)
 assert.equal(posts.length,1)
})

test('current clients remove hidden support menus and load the shared entry before relay settings',()=>{
 for(const name of ['public/index.html','public/desktop/desktop.html']){
  const html=fs.readFileSync(path.join(__dirname,'..',name),'utf8')
  assert.doesNotMatch(html,/id="(?:btn-donate|btn-feedback|btn-doctor|feedback-sheet|feedback-menu|feedback-backdrop)"/)
  assert.ok(html.indexOf('sponsor-entry.js')<html.indexOf('relay-settings.js'))
 }
 for(const name of ['public/app.js','public/desktop/desktop.js']){
  const source=fs.readFileSync(path.join(__dirname,'..',name),'utf8')
  assert.doesNotMatch(source,/(?:open|close|toggle)Feedback(?:Sheet|Menu)/)
  assert.doesNotMatch(source,/\$\('btn-(?:donate|feedback|doctor)'\)/)
 }
 const desktop=fs.readFileSync(path.join(__dirname,'../public/desktop/desktop.html'),'utf8')
 assert.match(desktop,/class="ds-action-item" data-ds-cmd/)
 assert.match(fs.readFileSync(path.join(__dirname,'../public/desktop/desktop.css'),'utf8'),/\.ds-action-item\{/)
})
