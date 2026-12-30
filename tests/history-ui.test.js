'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path')
const H=require('../public/history.js')
function domFixture(activity){
 let tick=0;const frames=new Map()
 class Node {
  constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.listeners={};this.hidden=false;this.clientHeight=400;this.clientWidth=360;this.scrollTop=0;this.height=40;this.innerHTML='';this.textContent=''}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn)}
  fire(name,event={}){for(const fn of this.listeners[name]||[])fn(event)}
  get nextSibling(){return this.parentNode?.children[this.parentNode.children.indexOf(this)+1]||null}
  insertBefore(node,cursor){node.remove();const i=cursor?this.children.indexOf(cursor):this.children.length;this.children.splice(i,0,node);node.parentNode=this}
  prepend(node){this.insertBefore(node,this.children[0])}
  append(node){this.insertBefore(node,null)}
  remove(){if(this.parentNode){const p=this.parentNode;p.children.splice(p.children.indexOf(this),1);this.parentNode=null}}
  replaceChildren(){for(const c of [...this.children])c.remove()}
  querySelectorAll(){return this.children.filter(c=>c.className==='history-entry')}
  get scrollHeight(){return this.children.reduce((n,c)=>n+(c.hidden||c.className==='history-live'&&!c.innerHTML||c.className==='history-empty'&&!c.textContent?0:c.height),0)}
  getBoundingClientRect(){if(!this.parentNode)return {top:0,bottom:400};let top=-this.parentNode.scrollTop;for(const c of this.parentNode.children){if(c===this)break;if(!c.hidden)top+=c.className==='history-live'&&!c.innerHTML?0:c.height}return {top,bottom:top+this.height}}
 }
 const context=vm.createContext({document:{createElement:tag=>new Node(tag)},requestAnimationFrame:fn=>{const id=++tick;frames.set(id,fn);return id},cancelAnimationFrame:id=>frames.delete(id),Date,JSON,Map,Set,WeakMap,Promise,globalThis:{DshActivity:activity},module:{exports:{}}})
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/history.js'),'utf8'),context)
 const box=new Node('box'),api=context.module.exports,view=new api.HistoryView(box,{html:entry=>String(entry.seq),olderLabel:()=> 'Earlier',loadingLabel:()=> 'Loading',older:async()=>{}})
 return {box,view,api,flush:()=>{for(const [id,fn]of [...frames]){frames.delete(id);fn()}}}
}
const entries=(start,count)=>Array.from({length:count},(_,i)=>({seq:start+i,event:{type:'assistant/message',data:{text:'message '+(start+i)}}}))
test('Phone mounts the recent tail first, keeps live rows, and bounds the final window',()=>{
 const {view,flush}=domFixture(), data=entries(1,220)
 view.options.progressive=true
 view.set(data,{reset:true})
 assert.equal(view.nodes.size,10)
 assert.equal(view.unread,0)
 const latest=view.nodes.get(220).node
 flush()
 assert.equal(view.nodes.size,10)
 view.set(data.concat(entries(221,1)),{live:'partial'})
 assert.ok(view.nodes.has(221))
 flush()
 assert.equal(view.nodes.size,27)
 for(let i=0;i<12;i++)flush()
 assert.equal(view.nodes.size,180)
 assert.equal(view.nodes.get(220).node,latest)
 assert.equal(view.liveHtml,'partial')
 assert.equal(view.atBottom,true)
 assert.equal(view.unread,0)
})
test('Backfill preserves a reader anchor and stops on reveal, pause or session reset',()=>{
 const {view,box,flush}=domFixture()
 view.options.progressive=true
 view.set(entries(1,130),{reset:true})
 flush();flush()
 box.scrollTop=250
 view.reading=true
 const anchor=view.anchor()
 flush()
 assert.equal(view.anchor().seq,anchor.seq)
 assert.equal(view.anchor().top,anchor.top)
 view.pause()
 const start=view.start
 flush();flush()
 assert.equal(view.start,start)
 view.resume()
 flush();flush()
 assert.ok(view.start<start)
 assert.ok(view.reveal(3))
 flush()
 assert.ok(view.nodes.has(3))
 view.reset()
 view.set(entries(301,80),{reset:true})
 flush()
 view.reset()
 view.set(entries(700,1),{reset:true})
 flush();flush()
 assert.deepEqual([...view.nodes.keys()],[700])
})
test('Hidden tail does not flash retry and older action reveals local messages first',async()=>{
 const {view,flush}=domFixture()
 view.options.progressive=true
 view.options.html=e=>e.seq>90?'':String(e.seq)
 view.set(entries(1,100),{reset:true})
 assert.ok(view.nodes.has(90))
 assert.ok(!view.empty.parentNode)
 view.reset()
 view.set(entries(1,80),{reset:true,hasMore:true})
 view.options.older=()=>assert.fail('unexpected network request')
 await view.older()
 const start=view.start
 flush();flush()
 assert.equal(view.start,start)
 assert.ok(view.nodes.has(11))
})
test('Resizing chat follows the newest message without pulling a reader away from older messages',()=>{
 const {box,view,flush}=domFixture()
 view.set(entries(1,80),{reset:true});flush()
 const pin=()=>{box.scrollTop=box.scrollHeight-box.clientHeight;view.onScroll()}
 pin()
 box.clientHeight=230;view.resizeViewport()
 assert.equal(view.atBottom,true)
 pin()
 box.scrollTop-=105
 const reading=box.scrollTop
 box.clientHeight=190;view.resizeViewport()
 assert.equal(box.scrollTop,reading,'a drag can precede the scroll event')
 view.onScroll();box.clientHeight=260;view.resizeViewport()
 assert.equal(box.scrollTop,reading)
 pin()
 view.paused=true
 const paused=box.scrollTop
 box.clientHeight=170;view.resizeViewport()
 assert.equal(box.scrollTop,paused)
})
test('Keyboard dismissal and card expansion in the same frame preserve the latest message',()=>{
 const {box,view,flush}=domFixture()
 box.clientHeight=100
 view.set(entries(1,80),{reset:true});flush()
 box.scrollTop=box.scrollHeight-box.clientHeight;view.onScroll()
 box.clientHeight=440
 box.scrollTop=box.scrollHeight-box.clientHeight
 box.fire('scroll')
 view.resizeViewport() // keyboard gone, cards still folded
 box.clientHeight=221
 view.resizeViewport() // cards restored before the next scroll callback
 flush()
 assert.equal(view.atBottom,true)
 assert.equal(view.reading,false)
})
test('A bad row cannot blank other messages, and retry can render the identical entry again',()=>{
 const {box,view}=domFixture(),all=entries(1,3);let fail=true
 view.options.html=entry=>{if(entry.seq===2&&fail)throw Error('malformed message');return String(entry.seq)};view.options.retry=()=>{}
 assert.doesNotThrow(()=>view.set(all,{reset:true}));assert.equal(view.renderErrors,1);assert.equal(box.querySelectorAll().length,3);assert.ok(box.children.includes(view.retry));assert.equal(view.suppress,true)
 fail=false;view.set(all);assert.equal(view.renderErrors,0);assert.ok(!box.children.includes(view.retry))
})

test('CRLF cache restore, paging to old poison rows and reopening retain text without renderer errors',async()=>{
 const storage=new Map(),context=vm.createContext({module:{exports:{}},globalThis:{},Date,JSON,Map,Set,WeakMap,Promise,localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)}})
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/history.js'),'utf8'),context,{timeout:1000})
 const cache=context.module.exports,render=require('./fixtures/bounded-markdown.cjs')(),all=entries(1,420)
 for(const seq of [1,60,61,180,181,240,241,420])all[seq-1].event.data.text='para\r\n# KEEP_'+seq+'\r\n> quote\r\n- item\r'
 const original=JSON.stringify(all)
 assert.equal(await cache.cacheSave('fixture','issue22',{events:all}),true)
 for(let reopen=0;reopen<2;reopen++){
  const restored=await cache.cacheLoad('fixture','issue22'),{view,box,flush}=domFixture(),seen=new Set()
  assert.equal(JSON.stringify(restored.events),original)
  view.options.html=entry=>{seen.add(entry.seq);return render(entry.event.data.text)}
  const check=()=>{flush();assert.equal(view.renderErrors,0);assert.ok(box.querySelectorAll().length<=H.WINDOW_SIZE);for(const node of box.querySelectorAll()){const seq=Number(node.dataset.historySeq);if(all[seq-1].event.data.text.includes('KEEP_'))assert.ok(node.innerHTML.includes('<h1>KEEP_'+seq+'</h1>'))}}
  view.set(restored.events,{reset:true});check();assert.ok(!seen.has(1),'oldest poison row initially outside window')
  while(view.start>0){box.scrollTop=0;view.intentUntil=Date.now()+1000;await view.older();check()}
  assert.ok(seen.has(1));assert.equal(seen.size,420)
  view.latest();check();assert.equal(view.end,420)
 }
 assert.equal(JSON.stringify(all),original,'rendering never rewrites the caller cache data')
})

test('issue 18: nonempty records with no renderable rows show a diagnostic and a working retry',()=>{
 const {view,box}=domFixture();let retries=0
 view.options.html=()=>'';view.options.unreadableLabel=()=> 'History could not be displayed';view.options.retry=()=>retries++
 view.set(entries(1,492),{reset:true,emptyLabel:'No messages'})
 assert.ok(box.children.includes(view.empty));assert.equal(view.empty.textContent,'History could not be displayed');assert.ok(box.children.includes(view.retry))
 view.retry.fire('click');assert.equal(retries,1)
 view.options.html=entry=>String(entry.seq);view.set(entries(1,1),{reset:true,emptyLabel:'No messages'});assert.ok(!box.children.includes(view.empty));assert.ok(!box.children.includes(view.retry))
})
test('activity expansion survives live HTML replacement and is cleared when changing conversations',()=>{
 const {box,view,flush}=domFixture(),query=box.querySelectorAll.bind(box)
 let html='',detail
 Object.defineProperty(view.live,'innerHTML',{get:()=>html,set:value=>{html=value;detail=value?{dataset:{activityKey:'reasoning-1'},open:false,querySelectorAll:()=>[]}:null}})
 view.live.querySelectorAll=()=>detail?[detail]:[]
 box.querySelectorAll=selector=>selector==='details[data-activity-key]'?(detail?[detail]:[]):query(selector)
 view.set(entries(1,1),{reset:true,live:'first thought'});flush();assert.equal(detail.open,false)
 detail.open=true;box.fire('toggle',{target:detail})
 view.set(view.entries,{live:'updated thought'});flush();assert.equal(detail.open,true)
 detail.open=false;box.fire('toggle',{target:detail})
 view.set(view.entries,{live:'another thought'});flush();assert.equal(detail.open,false)
 view.reset();assert.equal(view.disclosures.size,0)
 view.set(entries(1,1),{reset:true,live:'different conversation'});flush();assert.equal(detail.open,false)
})
test('expanded reasoning retains its row while streaming and when completion adds a summary to a full page', () => {
  const activity = require('../public/activity.js')
  const patches = []
  const { view, box, flush } = domFixture({
    groupKey: activity.groupKey,
    updateGroup: (_current, _next, previous, group) => patches.push([previous.items.at(-1).text, group.items.at(-1).text])
  })
  const thought = (seq, text, live, preceding = []) => ({
    seq, event: { type: 'activity/group' },
    view: { activityGroup: { items: [...preceding, { kind: 'reasoning', key: 'reasoning:[1,1,0]', text, live }] } }
  })
  const older = entries(1, 179)
  view.set([...older, thought(179.001, 'first', true)], { reset: true })
  flush()
  const original = box.querySelectorAll().at(-1)
  box.scrollTop = box.scrollHeight - box.clientHeight - 40
  box.fire('pointerdown')
  const anchor = view.anchor()
  view.set([...older, thought(179.001, 'first delta', true)])
  flush()
  assert.equal(box.querySelectorAll().at(-1), original)
  assert.equal(view.anchor().node, anchor.node)

  const summary = { seq: 183, event: { type: 'activity/turn' } }
  const reply = entries(185, 1)[0]
  const tool = { kind: 'tool', seq: 182 }
  view.set([...older, thought(182, 'second delta', true, [tool])])
  flush()
  assert.equal(box.querySelectorAll().at(-1), original)
  assert.equal(view.anchor().node, anchor.node)
  view.set([...older, summary, thought(184, 'final thought', false, [tool]), reply])
  flush()
  assert.equal(box.querySelectorAll().at(-1), original)
  assert.equal(original.dataset.historySeq, '184')
  assert.equal(view.anchor().node, anchor.node)
  assert.equal(view.unread, 1)
  assert.deepEqual(patches, [['first', 'first delta'], ['first delta', 'second delta'], ['second delta', 'final thought']])
})

test('rebuilding an open activity group restores tools and their lazy descendants',()=>{
 const activity=require('../public/activity.js')
 const {view}=domFixture(activity)
 const keyOf=html=>/data-activity-lazy="([^"]+)"/.exec(html)[1]
 const source=activity.tool({key:'tool:1',name:'parent',children:[{key:'tool:2',name:'nested',result:'finished'}]})
 function detail(key,body){
  const value={dataset:{activityKey:key},open:false,querySelectorAll:selector=>selector==='[data-activity-lazy]'?[body]:[]}
  body.closest=()=>value
  return value
 }
 const leafBody={dataset:{activityLazy:'tool:2'},innerHTML:'',querySelectorAll:()=>[]}
 const leaf=detail('tool:2',leafBody)
 const body={dataset:{activityLazy:keyOf(source)},innerHTML:'',querySelectorAll:()=>[leaf]}
 const tool=detail('tool:1',body)
 view.disclosures.set('tool:1',true);view.disclosures.set('tool:2',true)
 view.restoreDisclosures({querySelectorAll:()=>[tool]})
 assert.equal(tool.open,true)
 assert.equal(leaf.open,true)
 assert.match(leafBody.innerHTML,/finished/)
})
test('a completed turn reveals a group the reader opened and respects an explicit collapse',()=>{
 const {view,box}=domFixture()
 const summary={open:false,dataset:{activityKey:'activity-turn:1',activitySummary:'1'}}
 const group={open:true,parentNode:{},dataset:{activityTurn:'1'}}
 box.querySelectorAll=selector=>selector==='[data-activity-summary]'?[summary]:[group]
 view.updateActivityRows()
 assert.equal(summary.open,true)
 assert.equal(group.parentNode.hidden,false)
 summary.open=false
 view.rememberDisclosure(summary)
 view.updateActivityRows()
 assert.equal(summary.open,false)
 assert.equal(group.parentNode.hidden,true)
})
test('10,000 history records remain bounded while paging up and back down',async()=>{
 const {box,view,flush}=domFixture(),all=entries(1,10000);view.set(all,{reset:true});flush()
 let moves=0
 while(view.start>0){box.scrollTop=0;view.intentUntil=Date.now()+1000;await view.older();flush();assert.ok(box.querySelectorAll().length<=H.WINDOW_SIZE);assert.ok(view.nodes.size<=H.WINDOW_SIZE);moves++}
 assert.ok(moves>150);assert.equal(view.entries[view.start].seq,1)
 view.latest();flush();assert.equal(view.entries[view.end-1].seq,10000)
})
test('Image height changes do not suppress new replies; actual reading preserves the viewport',()=>{
 const {view,box,flush}=domFixture();view.set(entries(1,400),{reset:true});flush();box.querySelectorAll()[0].height=600
 view.set(entries(1,401));flush();assert.equal(view.end,401);assert.equal(box.querySelectorAll().at(-1).dataset.historySeq,'401')
 box.scrollTop=1000;view.intentUntil=Date.now()+1000;view.onScroll();flush();const anchor=view.anchor(),top=box.scrollTop,end=view.end
 view.set(entries(1,402));flush();assert.equal(view.end,end);assert.equal(view.anchor().seq,anchor.seq);assert.equal(box.scrollTop,top)
})
test('Identical remote records reuse DOM nodes and do not rebuild layout',()=>{
 const {view,box,flush,api}=domFixture(),old=entries(1,250);view.set(old,{reset:true});flush();view.reading=true;box.scrollTop=500
 const nodes=[...box.querySelectorAll()],anchor=view.anchor(),scroll=box.scrollTop
 const merged=api.reconcile(old,structuredClone(old),1);view.set(merged);flush()
 assert.equal(view.domChanged,false);assert.deepEqual(box.querySelectorAll(),nodes);assert.equal(view.anchor().seq,anchor.seq);assert.equal(box.scrollTop,scroll)
})

test('Unchanged rows keep their DOM and skip html rendering',()=>{
 const {view,box,flush}=domFixture();let calls=0
 view.options.html=entry=>{calls++;return String(entry.seq)}
 const all=entries(1,80)
 view.set(all,{reset:true});flush()
 const initial=calls, nodes=[...box.querySelectorAll()]
 view.set(all.map(entry=>({seq:entry.seq,event:entry.event,view:entry.view})));flush()
 assert.equal(calls,initial,'cloned but equivalent rows must not re-render markdown')
 assert.deepEqual(box.querySelectorAll(),nodes)
 const changed=all.map(entry=>({...entry,event:{...entry.event,data:{text:entry.event.data.text+'!'}}}))
 view.set(changed);flush()
 assert.ok(calls>initial,'changed rows still render')
})

test('New content never snaps a mid-scroll viewport to the tail after reading was cleared',()=>{
 const {view,box,flush}=domFixture();view.set(entries(1,200),{reset:true});flush()
 box.scrollTop=600;view.reading=false
 const anchor=view.anchor()
 view.set(entries(1,201));flush()
 assert.equal(view.anchor().seq,anchor.seq,'the same row stays at the viewport top')
 assert.ok(box.scrollTop<box.scrollHeight-box.clientHeight,'the viewport is not pulled to the tail')
})
test('appending to a full window preserves a visible anchor near the top',()=>{
 const {view,box,flush}=domFixture();const initial=entries(1,180)
 view.set(initial,{reset:true});flush()
 box.scrollTop=12
 const anchor=view.anchor()
 view.set([...initial,...entries(181,8)]);flush()
 assert.equal(view.anchor().seq,anchor.seq)
 assert.equal(box.scrollTop,12)
 assert.equal(view.unread,8)
 view.latest();flush()
 assert.equal(view.unread,0)
})

test('reading near the tail survives streaming, pointer intent and explicit follow requests',()=>{
 const {view,box,flush}=domFixture(),old=entries(1,190);view.set(old,{reset:true,live:'initial reasoning'});flush()
 box.scrollTop=box.scrollHeight-box.clientHeight-60;box.fire('pointerdown');const top=box.scrollTop,anchor=view.anchor(),nodes=[...box.querySelectorAll()]
 view.set([...old,...entries(191,1)],{follow:true,live:'growing reasoning'});flush()
 assert.equal(view.reading,true);assert.equal(box.scrollTop,top);assert.equal(view.anchor().seq,anchor.seq);assert.deepEqual(box.querySelectorAll(),nodes);assert.equal(view.live.innerHTML,'initial reasoning')
 box.fire('pointerdown');view.set([...old,...entries(191,2)],{live:'latest reasoning'});flush();assert.equal(view.reading,true);assert.equal(box.scrollTop,top)
 view.latest();flush();assert.equal(view.reading,false);assert.equal(view.live.innerHTML,'latest reasoning');assert.equal(view.end,192)
})

test('wheel up locks reading before the next scroll frame; downward scrolling can resume at the true tail',()=>{
 const {view,box,flush}=domFixture();view.set(entries(1,50),{reset:true});flush()
 box.scrollTop=box.scrollHeight-box.clientHeight-30;view.lastScrollTop=box.scrollTop
 box.fire('wheel',{deltaY:-30});view.set(entries(1,50),{live:'reasoning'});flush();assert.equal(view.reading,true)
 box.scrollTop=box.scrollHeight-box.clientHeight;box.fire('wheel',{deltaY:100});view.onScroll();assert.equal(view.reading,false)
})

test('opening a dedicated page defers hidden chat renders and restores its reading position',()=>{
 const {view,box,flush}=domFixture(),old=entries(1,220);view.set(old,{reset:true});flush();box.scrollTop=500;box.fire('pointerdown');const anchor=view.anchor(),nodes=[...box.querySelectorAll()]
 view.pause();box.scrollTop=0;view.pause();view.set([...old,...entries(221,4)],{live:'running'});assert.deepEqual(box.querySelectorAll(),nodes)
 view.resume();flush();assert.equal(box.scrollTop,500);assert.equal(view.anchor().seq,anchor.seq);assert.equal(view.entries.length,224);assert.equal(view.reading,true)
})

test('expanding or selecting history locks reading without treating layout scroll as a request to page older',()=>{
 const {view,box,flush}=domFixture();view.set(entries(1,400),{reset:true});flush();const start=view.start
 box.scrollTop=30;box.fire('pointerdown');view.onScroll();flush();assert.equal(view.reading,true);assert.equal(view.start,start)
})
test('Mutating the caller history array still renders new, replaced and removed messages',()=>{
 const {view,box,flush}=domFixture(),live=entries(1,2);view.set(live,{reset:true});flush()
 live.push(...entries(3,1));view.set(live);flush();assert.equal(box.querySelectorAll().at(-1).dataset.historySeq,'3')
 const old=box.querySelectorAll()[0];live[0]={...live[0],event:{type:'assistant/message',data:{text:'changed'}}};view.set(live);flush()
 assert.notEqual(box.querySelectorAll()[0],old)
 live.splice(1,1);view.set(live);flush();assert.deepEqual(box.querySelectorAll().map(node=>node.dataset.historySeq),['1','3'])
})
test('Ordered history insertion appends efficiently and correctly places replayed events',()=>{
 const data=entries(1,5000);let reads=0
 const counted=data.map(entry=>({...entry,get seq(){reads++;return entry.seq}}))
 H.insertSorted(counted,{seq:5001});assert.equal(reads,1)
 reads=0;H.insertSorted(counted,{seq:2500.5});assert.ok(reads<20);assert.equal(counted[2500].seq,2500.5)
 H.insertSorted(counted,{seq:2500.5,event:{type:'replacement'}});assert.equal(counted.length,5002);assert.equal(counted[2500].event.type,'replacement')
 assert.deepEqual(counted.map(entry=>entry.seq),[...counted.map(entry=>entry.seq)].sort((a,b)=>a-b))
})
test('Server page prepends once, keeps anchor and reveals older cached records',async()=>{
 const {view,box,flush}=domFixture();view.set(entries(61,60),{reset:true,hasMore:true});flush();box.scrollTop=0
 let calls=0,release;view.options.older=()=>{calls++;return new Promise(resolve=>{release=()=>{view.set(entries(1,120),{hasMore:false});resolve()}})}
 const first=view.older();await view.older();assert.equal(calls,1);release();await first;flush();assert.equal(view.start,0);assert.equal(view.entries[0].seq,1);assert.equal(box.querySelectorAll().find(node=>node.dataset.historySeq==='61').getBoundingClientRect().top,40)
})
test('Reconciliation replaces changed entries, removes absent authoritative entries and preserves live tail',()=>{
 const old=entries(1,8),incoming=entries(4,3);incoming[1].event.data.text='changed'
 const merged=H.reconcile(old,incoming,4,true,8)
 assert.deepEqual(merged.map(e=>e.seq),[1,2,3,4,5,6,8]);assert.equal(merged[3],old[3]);assert.notEqual(merged[4],old[4]);assert.equal(merged.at(-1),old.at(-1))
})
function loaderFixture(file){
 const source=fs.readFileSync(path.join(__dirname,'../public',file),'utf8'),start=source.indexOf('async function loadHistory('),end=source.indexOf(file==='app.js'?'function insertLiveEvent(':'const INTERESTING_EVENTS',start)
 const state={byId:new Map(),current:'a',history:{visible:entries(10,3),minSeq:10,partialReasoning:new Map(),reasoningVersion:0,hasMore:true}},calls=[],renders=[];let resolve,reject,valid=true
 const context=vm.createContext({state,Date,Number,Map,Set,Math,AbortController,clearTimeout,window:{DshHistory:H,DshNetwork:require('../public/network.js')},captureConnection:()=>({valid:()=>valid}),getConversationView:()=>({more:{},options:{loadingLabel:()=>''}}),rpc:(_,payload)=>{calls.push(payload);return new Promise((a,b)=>{resolve=a;reject=b})},historySource:value=>{state.history.source=value},setSessionRecovery:()=>{},hydrateSessionProjections:()=>{},applyReasoningStreamEvent:()=>{},noteSessionTurnTime:()=>{},shouldShowEvent:type=>!['session/title','title'].includes(type),trimVisible:()=>{},applyReasoningBaseline:()=>{},renderSessionTitle:()=>{},renderSessionSub:()=>{},renderSessionCards:()=>{},updateSessionActions:()=>{},renderHistory:(...args)=>renders.push(args),scheduleHistoryCacheSave:()=>{},collectApprovalEvent:()=>false,renderApprovalRecords:()=>{},renderApprovalRecordsDesktop:()=>{},document:{createElement:()=>({addEventListener:(_,fn)=>{context.retry=fn}})},$:()=>({innerHTML:'',textContent:'',append:()=>{}}),t:()=>'',esc:x=>x,authFailure:()=>{}})
 context.conversationView={reading:true}
 vm.runInContext(source.slice(source.indexOf('function trimVisible('),start)+source.slice(start,end),context)
 return {state,calls,renders,load:context.loadHistory,resolve:value=>resolve(value),reject:error=>reject(error),invalidate:()=>{valid=false},setReading:value=>{context.conversationView.reading=value},retry:()=>context.retry()}
}
for(const file of ['app.js','desktop/desktop.js']){
 test(file+': offline refresh retains cached content and source, delayed A cannot overwrite B',async()=>{
  const h=loaderFixture(file),old=h.state.history.visible,p=h.load(true);assert.equal(h.state.history.source,'syncing');h.reject(new Error('offline'));await p;assert.equal(h.state.history.visible,old);assert.equal(h.state.history.source,'offline')
  const pending=h.load(true);h.state.current='b';h.state.history={visible:entries(100,1)};h.resolve({events:[{event:{seq:7,type:'assistant/message'}}]});await pending;assert.equal(h.state.history.visible[0].seq,100)
 })
 test(file+': parallel older requests coalesce and a non-progressing cursor stops paging',async()=>{
  const h=loaderFixture(file),p=h.load(false);await h.load(false);assert.equal(h.calls.length,1);h.resolve({events:[{event:{seq:10,type:'session/title'}}],hasMore:true});await p;assert.equal(h.state.history.hasMore,false)
 })
 test(file+': repeated remote paging stays bounded without losing the oldest cursor',async()=>{
  const h=loaderFixture(file);h.state.history.visible=entries(20001,60);h.state.history.minSeq=20001;h.state.history.seqs=new Set(h.state.history.visible.map(e=>e.seq))
  for(let i=0;i<120;i++){const before=h.state.history.minSeq,p=h.load(false);h.resolve({events:entries(before-60,60).map(e=>({event:{...e.event,seq:e.seq}})),hasMore:true});await p;assert.ok(h.state.history.visible.length<=5000);assert.equal(h.state.history.seqs.size,h.state.history.visible.length);assert.equal(h.state.history.minSeq,before-60)}
  assert.equal(h.state.history.tailEvicted,true);assert.equal(h.state.history.visible[0].seq,h.state.history.minSeq)
 })
 test(file+': full snapshots remove stale cache; trimming resumes at the new retained cursor',async()=>{
  const h=loaderFixture(file);h.setReading(false)
  const p=h.load(true);h.resolve({events:entries(100,3).map(e=>({event:{...e.event,seq:e.seq}})),hasMore:false});await p;assert.deepEqual(h.state.history.visible.map(e=>e.seq),[100,101,102])
  const next=h.load(true);h.resolve({events:entries(1,5001).map(e=>({event:{...e.event,seq:e.seq}})),hasMore:false});await next
  assert.equal(h.state.history.visible.length,5000);assert.equal(h.state.history.minSeq,2);assert.equal(h.state.history.hasMore,true)
  const older=h.load(false);assert.equal(h.calls.at(-1).beforeSeq,2);h.resolve({events:[{event:{seq:1,type:'assistant/message'}}],hasMore:false});await older;assert.equal(h.state.history.visible[0].seq,1)
 })
 test(file+': first-load failure has a working retry and does not remain loading',async()=>{
  const h=loaderFixture(file);h.state.history.visible=[]
  const p=h.load(true);h.reject(new Error('offline'));await p;assert.equal(h.state.history.loading,false)
  h.retry();assert.equal(h.calls.length,2);h.resolve({events:[{event:{seq:1,type:'assistant/message'}}],hasMore:false});await new Promise(resolve=>setImmediate(resolve));assert.equal(h.state.history.visible[0].seq,1);assert.equal(h.state.history.loading,false)
 })
 test(file+': cache restoration precedes remote history and navigation cleanup does not wait for network',()=>{
  const s=fs.readFileSync(path.join(__dirname,'../public',file),'utf8'),start=s.indexOf('async function openSession('),end=s.indexOf('async function closeSession',start),open=s.slice(start,end)
  assert.ok(open.indexOf('await restoreCachedHistory()')<open.indexOf('await loadHistory'))
  assert.match(open,/void archiveEmptySessionOnLeave/)
  assert.match(open,/state\.history!==openingHistory.*!openingConnection\.valid\(\)/)
 })
}
test('Local cache isolates credentials, bounds quota fallback, and can be cleared',async()=>{
 const data={},storage={getItem:key=>data[key]??null,setItem:(key,value)=>{data[key]=value},removeItem:key=>{delete data[key]}}
 Object.defineProperty(globalThis,'localStorage',{value:new Proxy(storage,{ownKeys:()=>Object.keys(data),getOwnPropertyDescriptor:()=>({enumerable:true,configurable:true})}),configurable:true})
 try{
  assert.equal(await H.cacheSave('identity-a','same',{events:entries(1,20)}),true)
  assert.equal(await H.cacheLoad('identity-b','same'),null);assert.equal((await H.cacheLoad('identity-a','same')).events.length,20)
  for(let i=0;i<13;i++)await H.cacheSave('identity-a','session'+i,{events:entries(1,2)})
  assert.equal(await H.cacheLoad('identity-a','same'),null)
  const big=entries(1,20).map(e=>({...e,event:{data:{text:'x'.repeat(100000)}}}));await H.cacheSave('identity-b','large',{events:big,minSeq:1})
  const restored=await H.cacheLoad('identity-b','large');assert.ok(restored.events.length<20);assert.equal(restored.minSeq,restored.events[0].seq);assert.equal(restored.hasMore,true)
  await H.cacheRemove('identity-b','large');assert.equal(await H.cacheLoad('identity-b','large'),null)
  await H.cacheClear();assert.equal(await H.cacheLoad('identity-a','session12'),null)
 }finally{delete globalThis.localStorage}
})
test('IndexedDB transaction failure falls back to local storage, evicting older same-identity cache on quota',async()=>{
 const data=new Map(),storage={getItem:key=>data.get(key)||null,removeItem:key=>data.delete(key),setItem:(key,value)=>{if(key.includes(':session:')&&data.has('scope:session:old'))throw Error('quota');data.set(key,value)}}
 data.set('scope:session:old','old');data.set('scope:cache-index',JSON.stringify(['scope:session:old']))
 const db={transaction:()=>{const tx={objectStore:()=>({put:()=>{},index:()=>({openKeyCursor:()=>({})})})};queueMicrotask(()=>tx.onabort?.());return tx}}
 const indexedDB={open:()=>{const request={result:db};queueMicrotask(()=>request.onsuccess());return request}}
 const context=vm.createContext({module:{exports:{}},globalThis:{},indexedDB,localStorage:storage,IDBKeyRange:{bound:()=>[]},setTimeout,clearTimeout,queueMicrotask,Date,JSON,Map,Set,WeakMap})
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/history.js'),'utf8'),context)
 assert.equal(await context.module.exports.cacheSave('scope','new',{events:entries(1,3)}),true)
 assert.equal(data.has('scope:session:old'),false);assert.ok(data.has('scope:session:new'))
})

test('a stalled IndexedDB read falls back to local storage within its deadline',async()=>{
 const timers=new Map();let seq=0,request,aborted=false
 const db={transaction:()=>({abort:()=>{aborted=true},objectStore:()=>({get:()=>request={}})})}
 const indexedDB={open:()=>{const open={result:db};queueMicrotask(()=>open.onsuccess());return open}}
 const c=vm.createContext({module:{exports:{}},globalThis:{},indexedDB,localStorage:{getItem:()=>JSON.stringify({events:[{seq:7}]})},setTimeout:fn=>{timers.set(++seq,fn);return seq},clearTimeout:id=>timers.delete(id),queueMicrotask,Date,JSON,Map,Set,WeakMap})
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/history.js'),'utf8'),c)
 const pending=c.module.exports.cacheLoad('scope','same');await new Promise(setImmediate)
 assert.equal(timers.size,1);timers.values().next().value()
 const value=await pending;assert.equal(value.events[0].seq,7);assert.equal(aborted,true);assert.equal(timers.size,0)
 request.result={events:[{seq:1}]};request.onsuccess();assert.equal(value.events[0].seq,7)
})

test('notification navigation reveals only exact loaded entries and keeps a bounded window', () => {
  const {view, box, flush} = domFixture()
  view.set(entries(10,420),{reset:true}); flush()
  const start=view.start
  assert.equal(view.reveal(2),null)
  assert.equal(view.start,start)
  const node=view.reveal(42)
  assert.equal(node.dataset.historySeq,'42')
  assert.equal(node.parentNode,box)
  assert.ok(view.end-view.start <= H.WINDOW_SIZE)
  view.latest(); flush()
  assert.equal(view.end,420)
})
