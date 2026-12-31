/* Shared bounded conversation rendering and asynchronous local cache. No dependencies. */
'use strict';
;(function(root) {
  const WINDOW_SIZE = 180, WINDOW_STEP = 60, fingerprints = new WeakMap()
  const FIRST_ROWS = 10, BACKFILL_ROWS = 16
  function signature(entry) {
    if (!fingerprints.has(entry)) fingerprints.set(entry, JSON.stringify([entry.seq, entry.event, entry.view]))
    return fingerprints.get(entry)
  }
  function reconcile(previous, incoming, floor = -Infinity, retainOlder = true, ceiling = Infinity) {
    const old = new Map(previous.map(entry => [entry.seq, entry]))
    const next = new Map(previous.filter(entry => entry.seq >= ceiling || (retainOlder && entry.seq < floor)).map(entry => [entry.seq, entry]))
    for (const entry of incoming) {
      const existing = old.get(entry.seq)
      next.set(entry.seq, existing && signature(existing) === signature(entry) ? existing : entry)
    }
    return [...next.values()].sort((a,b) => a.seq-b.seq)
  }
  function insertSorted(entries, entry) {
    if (!entries.length || entries[entries.length-1].seq < entry.seq) { entries.push(entry); return }
    let low=0,high=entries.length
    while(low<high){const middle=(low+high)>>>1;if(entries[middle].seq<entry.seq)low=middle+1;else high=middle}
    if(entries[low]?.seq===entry.seq)entries[low]=entry
    else entries.splice(low,0,entry)
  }
  function activityGroupKey(entry) {
    const group = entry?.view?.activityGroup
    return group && globalThis.DshActivity?.groupKey?.(group)
  }

  class HistoryView {
    constructor(box, options) {
      this.box=box; this.options=options; this.entries=[]; this.start=0; this.end=0; this.nodes=new Map(); this.disclosures=new Map(); this.reading=false; this.suppress=false; this.frame=0; this.pendingOlder=false
      this.more=document.createElement('button'); this.more.type='button'; this.more.className='history-page-control'; this.more.textContent=options.olderLabel()
      this.more.addEventListener('click',()=>this.older())
      this.empty=document.createElement('div'); this.empty.className='history-empty'
      this.retry=document.createElement('button');this.retry.type='button';this.retry.className='history-page-control';this.retry.textContent=options.retryLabel?.()||'Retry'
      this.retry.addEventListener('click',()=>options.retry?.())
      this.live=document.createElement('div'); this.live.className='history-live'
      box.addEventListener('toggle',event=>{
        const detail=event.target
        if(detail?.dataset?.activityKey){
          this.rememberDisclosure(detail)
          // The document capture listener has already hydrated the opened body.
          if(detail.open)this.restoreDisclosures(detail)
        }
        if(detail?.dataset?.activitySummary!=null)this.updateActivityRows()
      },true)
      const intent=()=>{this.intentUntil=Date.now()+1200}
      const hold=()=>{intent();this.reading=true;this.options.changed?.(this)}
      box.addEventListener('wheel',event=>{intent();if(event.deltaY<0)hold()},{passive:true})
      box.addEventListener('touchstart',event=>{this.touchY=event.touches?.[0]?.clientY;this.lastScrollTop=box.scrollTop},{passive:true})
      box.addEventListener('touchmove',event=>{const y=event.touches?.[0]?.clientY;intent();if(y>this.touchY)hold();this.touchY=y},{passive:true})
      // Pressing a card or selecting text pauses following, but only when actually
      // scrolled away from the tail: tapping at the bottom must not fake "new content".
      box.addEventListener('pointerdown',()=>{this.lastScrollTop=box.scrollTop;this.intentUntil=0;if(!this.atBottom)this.reading=true;this.options.changed?.(this)},{passive:true})
      box.addEventListener('keydown',event=>{if(['ArrowUp','PageUp','Home'].includes(event.key))hold();else if(['ArrowDown','PageDown','End'].includes(event.key))intent()})
      box.addEventListener('scroll',()=>{
        if(this.suppress || this.frame)return
        this.frame=requestAnimationFrame(()=>{this.frame=0;this.onScroll()})
      },{passive:true})
    }
    anchor() {
      const box=this.box, bounds=box.getBoundingClientRect()
      for(const node of box.querySelectorAll('.history-entry')){
        if(node.hidden)continue
        const row=node.getBoundingClientRect()
        if(row.bottom<bounds.top+1)continue
        const anchor={seq:Number(node.dataset.historySeq),node,top:row.top,scrollTop:box.scrollTop}
        // Within a tall group, use the visible tool/reasoning heading as the anchor.
        for(const summary of node.querySelectorAll('details[data-activity-key] > summary')){
          const rect=summary.getBoundingClientRect()
          if(rect.bottom<=bounds.top||rect.top>=bounds.bottom||rect.height===0)continue
          anchor.activity={key:summary.parentNode.dataset.activityKey,top:rect.top}
          break
        }
        return anchor
      }
      return null
    }
    get unread() {return Math.max(0,this.entries.length-this.end)}
    get hasPending() {return this.unread>0||(this.pendingLive||'')!==(this.liveHtml||'')}
    /** Real viewport position, not an intent flag: a stale `reading` must never keep the jump button up at the bottom. */
    get atBottom() {const box=this.box;return box.scrollHeight-box.scrollTop-box.clientHeight<=24}
    set(entries, {reset=false, follow=false, live='', hasMore=false, loading=false, emptyLabel=''}={}) {
      if(this.paused){this.pending={entries:entries.slice(),options:{reset,follow,live,hasMore,loading,emptyLabel}};return}
      // A stale flag is cleaned up only when no gesture is in progress: while the user is
      // actively scrolling up from the bottom a stream update must not clear `reading`,
      // otherwise every chunk snaps the view back to the tail.
      if(this.reading&&Date.now()>(this.intentUntil||0)&&this.atBottom&&this.end>=this.entries.length)this.reading=false
      this.pendingLive=live
      // Reading is explicit user intent. A stream update never changes it by proximity.
      if(this.reading&&!reset)live=this.liveHtml||''
      if(!reset&&!this.renderErrors&&entries.length===this.entries.length&&entries.every((entry,i)=>entry===this.entries[i])&&hasMore===this.hasMore&&loading===this.loading&&(this.end===entries.length?live:'')===this.liveHtml){this.more.disabled=loading;this.more.textContent=loading?this.options.loadingLabel():this.options.olderLabel();this.domChanged=false;this.options.changed?.(this);return}
      const oldWidth=this.end-this.start
      // Real position wins over the intent flag: never snap a reader back to the tail just
      // because a layout scroll cleared `reading` while new content arrived.
      const wasAtBottom=this.atBottom
      const anchor=this.anchor(), oldStart=this.entries[this.start], oldEnd=this.entries[Math.max(this.start,this.end-1)]
      const anchoredEntry=anchor && this.entries.find(entry=>entry.seq===anchor.seq)
      const positionOf = old => {
        if (!old) return -1
        const key = activityGroupKey(old)
        return key ? entries.findIndex(entry => activityGroupKey(entry) === key) : entries.findIndex(entry => entry.seq === old.seq)
      }
      this.entries=entries.slice(); this.hasMore=hasMore; this.loading=loading
      if(reset || !this.end){this.end=entries.length;this.start=Math.max(0,this.end-WINDOW_SIZE);this.reading=false}
      else if(!this.reading && this.end>=this.previousLength){
        this.end=entries.length;this.start=Math.max(0,this.end-WINDOW_SIZE)
        // Appending to a full window must not evict its visible anchor.
        if(!wasAtBottom&&anchor){
          const position=positionOf(anchoredEntry)
          if(position>=0&&position<this.start){
            this.start=Math.max(0,positionOf(oldStart))
            this.reading=true
          }
        }
      }
      else {
        let start=positionOf(oldStart),end=positionOf(oldEnd)
        if(start<0)start=positionOf(anchoredEntry)
        this.start=Math.max(0,start-(this.pendingOlder?WINDOW_STEP:0))
        // A completed turn can add a summary ahead of the open live row. Keep the
        // row in the window when both it and the viewport anchor still fit.
        const startToKeepEnd = end + 1 - WINDOW_SIZE
        if (!this.pendingOlder && startToKeepEnd > this.start && activityGroupKey(oldEnd) && positionOf(anchoredEntry) >= startToKeepEnd) {
          this.start = startToKeepEnd
        }
        this.end=Math.min(entries.length,Math.max(this.start+1,end+1,this.start+Math.min(WINDOW_SIZE,oldWidth)))
      }
      this.previousLength=entries.length
      // Stage only the first populated window. Preserve its mounted rows
      // across cache reconciliation and live updates.
      if (reset || !oldWidth) {
        this.stopBackfill()
        if (!oldWidth && this.options.progressive && this.end - this.start > FIRST_ROWS) {
          this.start = this.end - FIRST_ROWS
          this.backfilling = true
        }
      } else if (this.backfilling) {
        const position = positionOf(oldStart)
        if (position >= 0 && position < this.end) this.start = Math.max(this.start, position)
        else this.stopBackfill()
      }
      this.emptyLabel=emptyLabel
      this.more.textContent=loading?this.options.loadingLabel():this.options.olderLabel();this.more.disabled=loading;this.more.hidden=this.start===0&&!hasMore
      this.liveHtml=this.reading&&!reset ? this.liveHtml||'' : this.end===entries.length?live:''
      this.render(anchor,reset || (!this.reading && wasAtBottom && this.end===entries.length))
      this.scheduleBackfill()
    }
    stopBackfill() {
      if (this.backfillFrame) cancelAnimationFrame(this.backfillFrame)
      this.backfilling = false
      this.backfillFrame = 0
    }
    scheduleBackfill() {
      if (!this.backfilling || this.backfillFrame || this.paused) return
      const step = () => {
        this.backfillFrame = 0
        if (!this.backfilling || this.paused) return
        const bottom = this.atBottom && !this.reading
        const anchor = bottom ? null : this.anchor()
        const floor = Math.max(0, this.end - WINDOW_SIZE)
        this.start = Math.max(floor, this.start - BACKFILL_ROWS)
        if (this.start === floor) this.backfilling = false
        this.render(anchor, bottom)
        if (this.backfilling && !this.paused) this.backfillFrame = requestAnimationFrame(step)
      }
      this.backfillFrame = requestAnimationFrame(() => { this.backfillFrame = requestAnimationFrame(step) })
    }
    rememberDisclosure(detail) {
      const key=detail.dataset.activityKey;if(!key)return
      this.disclosures.delete(key);this.disclosures.set(key,!!detail.open)
      if(this.disclosures.size>512)this.disclosures.delete(this.disclosures.keys().next().value)
    }
    captureDisclosures(node) {for(const detail of node.querySelectorAll('details[data-activity-key]'))this.rememberDisclosure(detail)}
    restoreDisclosures(node) {
      for(const detail of node.querySelectorAll('details[data-activity-key]')){
        const key=detail.dataset.activityKey
        if(this.disclosures.has(key))detail.open=this.disclosures.get(key)
        if(detail.open){
          // Hydrating a group creates disclosures absent from the original NodeList.
          for(const body of globalThis.DshActivity?.hydrate?.(detail)||[])this.restoreDisclosures(body)
        }
      }
    }
    updateActivityRows() {
      const rendered = new Map([...this.box.querySelectorAll('[data-activity-summary]')].map(el=>[el.dataset.activitySummary,el]))
      const groups=this.box.querySelectorAll('[data-activity-turn]')
      for(const detail of groups){
        const controller=rendered.get(detail.dataset.activityTurn)
        // Completing a turn can add its summary around a group the user is reading.
        if(detail.open&&controller&&!this.disclosures.has(controller.dataset.activityKey))controller.open=true
      }
      for(const detail of groups){
        const id=detail.dataset.activityTurn, controller=rendered.get(id), row=detail.parentNode
        // If the summary has scrolled out of the rendered page, keep this group reachable.
        row.hidden=!!controller&&!controller.open
      }
    }
    render(anchor, bottom=false) {
      const box=this.box, slice=this.entries.slice(this.start,Math.min(this.end,this.start+WINDOW_SIZE)), desired=[]
      this.captureDisclosures(box)
      this.end=this.start+slice.length
      const rangeKey=this.start+':'+this.end
      let changed=rangeKey!==this.lastRange || this.live.innerHTML!==this.liveHtml
      this.lastRange=rangeKey
      this.renderErrors=0
      const previousGroups = new Map()
      for (const cached of this.nodes.values()) if (cached.groupKey) previousGroups.set(cached.groupKey, cached)
      for(const entry of slice) {
        // Hidden events render an empty string; keeping their node would leave dead gaps.
        let key=null,cached=this.nodes.get(entry.seq),html,failed=false
        try{key=signature(entry)}catch{key=null}
        // Unchanged rows keep their DOM and skip markdown/JSON rendering entirely.
        if(key!=null&&cached?.key===key){desired.push(cached.node);continue}
        try{html=this.options.html(entry);if(key==null)key=signature(entry)}catch(error){failed=true;this.renderErrors++;key='render-error';globalThis.DshDiagnostics?.record('history.row',{phase:'failed',...globalThis.DshDiagnostics.errorFacts(error),category:'render'})}
        if(!html&&!failed){if(this.nodes.delete(entry.seq))changed=true;continue}
        if (!cached || cached.key !== key) {
          changed = true
          let node = document.createElement('div')
          node.className = 'history-entry'
          const group = entry.view?.activityGroup
          const groupKey = !failed && activityGroupKey(entry)
          if (failed) node.textContent = this.options.errorLabel?.() || 'This message could not be displayed. Retry loading history.'
          else {
            node.innerHTML = html
            const previous = groupKey && previousGroups.get(groupKey)
            if (previous) {
              // The live row can receive a durable sequence when the final message arrives.
              globalThis.DshActivity.updateGroup(previous.node.firstElementChild, node.firstElementChild, previous.group, group)
              node = previous.node
              previousGroups.delete(groupKey)
            }
            this.restoreDisclosures(node)
          }
          node.dataset.historySeq = String(entry.seq)
          cached = { key, node, groupKey, group }
          this.nodes.set(entry.seq, cached)
        }
        desired.push(cached.node)
      }
      // Filtered events can fill the entire tail. Avoid a false retry screen.
      if (!desired.length && this.backfilling && !this.liveHtml) {
        this.stopBackfill()
        this.start = Math.max(0, this.end - WINDOW_SIZE)
        return this.render(anchor, bottom)
      }
      this.more.hidden=(this.backfilling ? this.end <= WINDOW_SIZE : this.start===0)&&!this.hasMore
      const keep=new Set(desired)
      this.suppress=true
      for(const child of [...box.children])if(child!==this.more && child!==this.live && child!==this.empty && child!==this.retry && !keep.has(child))child.remove()
      if(this.more.parentNode!==box)box.prepend(this.more)
      let cursor=this.more.nextSibling
      for(const node of desired){if(node===cursor)cursor=cursor.nextSibling;else box.insertBefore(node,cursor)}
      this.updateActivityRows()
      const empty=!desired.length&&!this.liveHtml, unreadable=empty&&slice.length>0
      this.empty.textContent=unreadable?(this.options.unreadableLabel?.()||this.emptyLabel):this.emptyLabel
      if(empty){if(this.empty.parentNode!==box)box.append(this.empty)}else this.empty.remove()
      if((unreadable||this.renderErrors)&&this.options.retry){if(this.retry.parentNode!==box)box.append(this.retry)}else this.retry.remove()
      if(this.live.innerHTML!==this.liveHtml){this.live.innerHTML=this.liveHtml;this.restoreDisclosures(this.live)}
      if(this.live.parentNode!==box)box.append(this.live)
      if(bottom)box.scrollTop=box.scrollHeight
      else if(anchor){
        const current=anchor.node?.parentNode===box ? anchor.node : this.nodes.get(anchor.seq)?.node
        let summary
        if(anchor.activity){
          for(const heading of (current||box).querySelectorAll('details[data-activity-key] > summary')){
            if(heading.parentNode.dataset.activityKey!==anchor.activity.key||!heading.getClientRects().length)continue
            summary=heading
            break
          }
        }
        if(summary)box.scrollTop+=summary.getBoundingClientRect().top-anchor.activity.top
        else if(current?.parentNode===box&&!current.hidden)box.scrollTop+=current.getBoundingClientRect().top-anchor.top
        else box.scrollTop=anchor.scrollTop
      }
      const active=new Set(slice.map(entry=>entry.seq));for(const seq of this.nodes.keys())if(!active.has(seq))this.nodes.delete(seq)
      cancelAnimationFrame(this.releaseFrame);this.releaseFrame=requestAnimationFrame(()=>{this.suppress=false})
      this.lastScrollTop=box.scrollTop
      this.followFrom = this.atBottom ? box.scrollTop : null
      this.domChanged=changed
      this.options.changed?.(this)
    }
    // The deck and composer resize independently of message rendering. Follow only
    // a previously visible tail. A reader can scroll before the next scroll event.
    resizeViewport() {
      const box=this.box
      if(this.paused || !box.clientHeight || !this.entries.length)return
      if(this.followFrom!=null && !this.reading && !this.unread && box.scrollTop>=this.followFrom-1){
        box.scrollTop=box.scrollHeight
        this.lastScrollTop=box.scrollTop
      }
      this.followFrom=this.atBottom ? box.scrollTop : null
      this.options.changed?.(this)
    }
    onScroll() {
      const box=this.box, atBottom=this.atBottom
      // Position wins over the intent flag: reaching the bottom always resumes following,
      // no matter whether the scroll came from a wheel, a drag, a rail jump or momentum.
      this.followFrom=atBottom ? box.scrollTop : null
      if(atBottom)this.reading=false
      else if(Date.now()<this.intentUntil&&box.scrollTop<(this.lastScrollTop??box.scrollTop))this.reading=true
      this.lastScrollTop=box.scrollTop
      if(box.scrollTop<80 && Date.now()<this.intentUntil)this.older()
      else if(box.scrollHeight-box.scrollTop-box.clientHeight<120 && this.end<this.entries.length && Date.now()<this.intentUntil){const anchor=this.anchor();this.end=Math.min(this.entries.length,this.end+WINDOW_STEP);this.start=Math.max(0,this.end-WINDOW_SIZE);this.liveHtml=this.end===this.entries.length?this.pendingLive||'':'';this.render(anchor,atBottom)}
      else if(atBottom&&this.end>=this.entries.length&&this.liveHtml!==(this.pendingLive||'')){this.liveHtml=this.pendingLive||'';this.render(null,true)}
      this.options.scrolled?.(this)
      this.domChanged=false
      this.options.changed?.(this)
    }
    async older() {
      if(this.pendingOlder)return
      this.stopBackfill()
      if(this.start>0){const anchor=this.anchor();this.start=Math.max(0,this.start-WINDOW_STEP);this.end=Math.min(this.entries.length,this.start+WINDOW_SIZE);this.reading=true;if(this.end<this.entries.length)this.liveHtml='';this.render(anchor);return}
      if(!this.hasMore || this.loading)return
      this.reading=true
      this.pendingOlder=true
      try{await this.options.older()}finally{this.pendingOlder=false}
    }
    // Locate an already loaded record without fetching earlier pages or
    // replacing an absent notification target with the newest message.
    reveal(seq) {
      const index = this.entries.findIndex(entry => entry.seq === seq)
      if (this.paused || index < 0) return null
      if (index < this.start || index >= this.end) {
        this.stopBackfill()
        this.reading = true
        this.start = Math.max(0, Math.min(index - Math.floor(WINDOW_SIZE / 2), this.entries.length - WINDOW_SIZE))
        this.end = Math.min(this.entries.length, this.start + WINDOW_SIZE)
        this.liveHtml = this.end === this.entries.length ? this.pendingLive || '' : ''
        this.render(null)
      }
      const node = this.nodes.get(seq)?.node
      return node?.parentNode === this.box ? node : null
    }
    latest() {this.stopBackfill();this.reading=false;this.intentUntil=0;this.end=this.entries.length;this.start=Math.max(0,this.end-WINDOW_SIZE);this.liveHtml=this.options.live?.()??this.pendingLive??'';this.render(null,true)}
    pause() {if(!this.paused)this.savedScroll=this.box.scrollTop;this.paused=true}
    resume() {
      if(!this.paused)return
      this.paused=false;this.box.scrollTop=this.savedScroll||0
      const pending=this.pending;this.pending=null;if(pending)this.set(pending.entries,pending.options)
      this.scheduleBackfill()
    }
    reset() {this.stopBackfill();cancelAnimationFrame(this.frame);cancelAnimationFrame(this.releaseFrame);this.frame=0;this.entries=[];this.start=this.end=this.previousLength=0;this.lastRange='';this.nodes.clear();this.disclosures.clear();this.reading=false;this.pendingOlder=false;this.suppress=false;this.intentUntil=0;this.pendingLive='';this.pending=null;this.paused=false;this.followFrom=null;this.lastScrollTop=0;this.box.replaceChildren()}
  }
  const HISTORY_BYTES = 32 * 1024 * 1024
  const FALLBACK_HISTORY_BYTES = 2_500_000
  const HISTORY_ENTRIES = 80
  const historyRowKey = /^historyCacheV2:[a-f0-9]{64}:session:/
  const storedBytes = (text) => typeof TextEncoder === 'function' ? new TextEncoder().encode(text).length : text.length * 2

  let cacheEpoch=0
  let database
  function openDatabase() {
    if(database)return database
    database=new Promise(resolve=>{
      if(typeof indexedDB==='undefined'){resolve(null);return}
      let request,settled=false
      const done=db=>{if(settled){db?.close();return}settled=true;clearTimeout(timer);resolve(db)}
      const timer=setTimeout(()=>done(null),1500)
      try{request=indexedDB.open('dshRemoteHistoryV1',2)}catch{done(null);return}
      request.onupgradeneeded = event => {
        const store = event.oldVersion === 0
          ? request.result.createObjectStore('history', { keyPath: 'key' })
          : request.transaction.objectStore('history')
        if (event.oldVersion === 0) store.createIndex('scopeTime', ['scope', 'updatedAt'])
        store.createIndex('updatedAt', 'updatedAt')
      }
      request.onsuccess=()=>{request.result.onversionchange=()=>{request.result.close();database=null};done(request.result)}
      request.onerror=request.onblocked=()=>done(null)
    })
    return database
  }
  function decodeLegacy(raw,id) {
    if(!raw)return Promise.resolve(null)
    if(raw.length>250000&&typeof Worker!=='undefined')return new Promise(resolve=>{
      let worker,url,timer
      const done=value=>{clearTimeout(timer);worker?.terminate();if(url)URL.revokeObjectURL(url);resolve(value)}
      try{url=URL.createObjectURL(new Blob(["self.onmessage=e=>{try{self.postMessage(JSON.parse(e.data.raw)[e.data.id]||null)}catch{self.postMessage(null)}}"],{type:'text/javascript'}));worker=new Worker(url);worker.onmessage=e=>done(e.data);worker.onerror=()=>done(null);timer=setTimeout(()=>done(null),3000);worker.postMessage({raw,id})}catch{done(null)}
    })
    try{return Promise.resolve(JSON.parse(raw)[id]||null)}catch{return Promise.resolve(null)}
  }
  const cacheKey=(scope,id)=>scope+':session:'+encodeURIComponent(id)
  const TRACE_BLOCKS = new Set(['thinking', 'reasoning', 'tool-call', 'tool-result'])
  function compactCacheEvents(events) {
    let starts = 0, prompts = 0, turnStart = -1, promptStart = -1
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]?.event
      if (event?.type === 'turn/start' && ++starts === 2) { turnStart = i; break }
      const source = event?.data?.source ?? event?.data?.message?.source
      if (event?.type === 'user/message' && (!source || source.kind === 'user') && ++prompts === 2) promptStart = i
    }
    const keepTracesFrom = turnStart >= 0 ? turnStart : Math.max(0, promptStart)
    const kept = []
    for (let i = 0; i < events.length; i++) {
      const entry = events[i], event = entry?.event
      if (i >= keepTracesFrom || !event) { kept.push(entry); continue }
      const { type, data } = event
      if (typeof type === 'string' && type.startsWith('tool/')) continue
      if (type === 'assistant/attempt' && data?.stream) {
        kept.push({ ...entry, event: { ...event, data: { ...data, stream: [] } } })
      } else if (type === 'assistant/message') {
        const message = data?.message, content = message?.content ?? data?.content
        if (!Array.isArray(content) || !content.some(block => TRACE_BLOCKS.has(block?.type))) {
          kept.push(entry)
        } else {
          const blocks = content.filter(block => !TRACE_BLOCKS.has(block?.type))
          if (blocks.length) kept.push({ ...entry, event: { ...event, data: message?.content
            ? { ...data, message: { ...message, content: blocks } } : { ...data, content: blocks } } })
        }
      } else kept.push(entry)
    }
    return kept
  }
  function compactCachedValue(value) {
    if (!Array.isArray(value?.events) || value.traceTurns === 2) return value
    return { ...value, events: compactCacheEvents(value.events), traceTurns: 2 }
  }
  async function cacheLoad(scope,id,legacy) {
    const key=cacheKey(scope,id),db=await openDatabase()
    if(db){const value=await new Promise(resolve=>{
      let tx,settled=false
      const done=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value)}
        const timer=setTimeout(()=>{globalThis.DshDiagnostics?.storageFailure(scope,{name:'TimeoutError'},'indexeddb');done(null);try{tx?.abort()}catch{}},1500)
      try{tx=db.transaction('history');const request=tx.objectStore('history').get(key);request.onsuccess=()=>done(request.result);request.onerror=tx.onabort=tx.onerror=()=>done(null)}catch{done(null)}
    });if(value)return compactCachedValue(value)}
    try{const value=JSON.parse(localStorage.getItem(key)||'null');if(value)return compactCachedValue(value)}catch{}
    // One-time compatibility with the old per-connection JSON cache.
    try{const value=await legacy?.(id);if(value){void cacheSave(scope,id,value);return compactCachedValue(value)}return null}catch{return null}
  }
  function pruneHistory(store) {
    const request = store.index('updatedAt').openCursor(null, 'prev')
    let bytes = 0, count = 0, full = false
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const size = cursor.value.cacheBytes ?? storedBytes(JSON.stringify(cursor.value))
      full ||= ++count > HISTORY_ENTRIES || bytes + size > HISTORY_BYTES
      if (full) cursor.delete()
      else bytes += size
      cursor.continue()
    }
  }
  function pruneHistoryFallback(activeKey, activeValue) {
    if (!historyRowKey.test(activeKey)) return
    const rows = Object.keys(localStorage).filter(key => key !== activeKey && historyRowKey.test(key)).map(key => {
      const value = localStorage.getItem(key)
      let updatedAt = 0
      try { updatedAt = Number(JSON.parse(value)?.updatedAt) || 0 } catch {}
      return { key, updatedAt, bytes: (value?.length || 0) * 2 }
    }).sort((a, b) => b.updatedAt - a.updatedAt)
    let bytes = activeValue.length * 2, count = 1, full = false
    for (const row of rows) {
      full ||= ++count > HISTORY_ENTRIES || bytes + row.bytes > FALLBACK_HISTORY_BYTES
      if (full) localStorage.removeItem(row.key)
      else bytes += row.bytes
    }
  }
  async function cacheSave(scope,id,value,maxEvents=Infinity) {
    const epoch=cacheEpoch,key=cacheKey(scope,id),kept=[];let size=0
    const events=compactCacheEvents(value.events||[])
    for(let i=events.length-1;i>=0&&kept.length<maxEvents;i--){const entry=events[i],length=signature(entry).length;if(size+length>750000)break;kept.push(entry);size+=length}
    if(!kept.length)return false
    kept.reverse()
    const data={...value,events:kept,traceTurns:2,minSeq:kept.length<events.length?kept[0].seq:value.minSeq??kept[0].seq,hasMore:value.hasMore||kept.length<events.length,key,scope,id,updatedAt:Date.now()},db=await openDatabase()
    if(epoch!==cacheEpoch)return false
    if(db)try{const saved=await new Promise(resolve=>{
      const tx=db.transaction('history','readwrite'),store=tx.objectStore('history')
      store.put({ ...data, cacheBytes: storedBytes(JSON.stringify(data)) })
      let settled=false
      const done=value=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value)}
      const timer=setTimeout(()=>{done(false);try{tx.abort()}catch{}},1500)
      let count=0;const request=store.index('scopeTime').openKeyCursor(IDBKeyRange.bound([scope,0],[scope,Number.MAX_SAFE_INTEGER]),'prev')
      request.onsuccess=()=>{const cursor=request.result;if(!cursor){pruneHistory(store);return}if(++count>10)store.delete(cursor.primaryKey);cursor.continue()}
      tx.oncomplete=()=>done(true);tx.onabort=tx.onerror=()=>{globalThis.DshDiagnostics?.storageFailure(scope,tx.error||{name:'UnknownError'},'indexeddb');done(false)}
    });if(saved)return true}catch(error){globalThis.DshDiagnostics?.storageFailure(scope,error,'indexeddb')}
    if(epoch!==cacheEpoch)return false
    try{
      const indexKey=scope+':cache-index',index=JSON.parse(localStorage.getItem(indexKey)||'[]').filter(item=>item!==key),serialized=JSON.stringify(data)
      if (serialized.length * 2 > FALLBACK_HISTORY_BYTES) return false
      pruneHistoryFallback(key, serialized)
      let diagnosed=false
      while(true){try{localStorage.setItem(key,serialized);break}catch(error){if(!diagnosed){diagnosed=true;globalThis.DshDiagnostics?.storageFailure(scope,error)}if(!index.length)throw error;localStorage.removeItem(index.pop())}}
      index.unshift(key)
      for(const removed of index.splice(10))localStorage.removeItem(removed)
      localStorage.setItem(indexKey,JSON.stringify(index));return kept.length>0
    }catch{return false}
  }
  async function cacheRemove(scope,id) {const key=cacheKey(scope,id);try{localStorage.removeItem(key)}catch{};const db=await openDatabase();if(db)try{db.transaction('history','readwrite').objectStore('history').delete(key)}catch{}}
  async function cacheInspect(mode,action,fallback) {
    const db=await openDatabase();if(!db)return fallback
    return new Promise(resolve=>{
      let tx,value=fallback,settled=false
      const done=result=>{if(settled)return;settled=true;clearTimeout(timer);resolve(result)}
      const timer=setTimeout(()=>{done(fallback);try{tx?.abort()}catch{}},1500)
      try{tx=db.transaction('history',mode);tx.oncomplete=()=>done(value);tx.onabort=tx.onerror=()=>done(fallback);action(tx.objectStore('history'),result=>{value=result})}catch{done(fallback)}
    })
  }
  // A disconnected computer has no authoritative session list. Only list
  // history actually saved on this client, within the selected route scopes.
  async function cacheCatalog(scopes, hostKey) {
    const rows=new Map(), allowed=new Set(scopes)
    if(!hostKey||!allowed.size)return []
    function add(value, key){
      const {scope,id,updatedAt,title}=value||{}
      if(!allowed.has(scope)||typeof id!=='string'||!id||!Number.isFinite(updatedAt)||
          (value.hostKey!=null&&value.hostKey!==hostKey)||!Array.isArray(value.events)||!value.events.length)return
      if(key!==cacheKey(scope,id)||value.key!==key||rows.get(id)?.updatedAt>=updatedAt)return
      rows.set(id,{scope,id,updatedAt,title:typeof title==='string'?title:''})
    }
    await cacheInspect('readonly',(store,result)=>{
      const index=store.index('scopeTime')
      for(const scope of allowed){
        const range=IDBKeyRange.bound([scope,0],[scope,Number.MAX_SAFE_INTEGER])
        const request=index.openCursor(range,'prev')
        request.onsuccess=()=>{
          const cursor=request.result
          if(!cursor)return
          add(cursor.value,cursor.primaryKey)
          cursor.continue()
        }
      }
      result(true)
    },false)
    for(const scope of allowed)try{
      const keys=JSON.parse(localStorage.getItem(scope+':cache-index')||'[]')
      if(Array.isArray(keys))for(const key of keys.slice(0,10)){
        if(typeof key!=='string'||!key.startsWith(scope+':session:'))continue
        try{add(JSON.parse(localStorage.getItem(key)),key)}catch{}
      }
    }catch{}
    return [...rows.values()].sort((a,b)=>b.updatedAt-a.updatedAt)
  }
  async function cacheStats() {
    const rows=new Map(),bytes=value=>value.cacheBytes ?? storedBytes(JSON.stringify(value))
    const available=await cacheInspect('readonly',(store,result)=>{
      const request=store.openCursor()
      request.onsuccess=()=>{const cursor=request.result;if(!cursor){result(true);return}rows.set(cursor.primaryKey,bytes(cursor.value));cursor.continue()}
    },false)
    try{for(const key of Object.keys(localStorage))if(key.includes(':session:')||/^(?:(?:history|sessions)Cache|dsh-remote-(?:sessions|history))/.test(key)){
      if(key.endsWith(':cache-index'))continue
      const text=localStorage.getItem(key);if(text&&!rows.has(key))rows.set(key,typeof TextEncoder==='function'?new TextEncoder().encode(text).length:text.length*2)
    }}catch{}
    return {available:available||typeof indexedDB==='undefined',count:rows.size,bytes:[...rows.values()].reduce((a,b)=>a+b,0)}
  }
  async function cacheClear(scope) {
    cacheEpoch++
    try{for(const key of Object.keys(localStorage))if(scope===undefined?(key.includes(':session:')||key.endsWith(':cache-index')||/^(?:(?:history|sessions)Cache|dsh-remote-(?:sessions|history))/.test(key)):(key===scope||key.startsWith(scope+':')||key===scope.replace(/^history/,'sessions')))localStorage.removeItem(key)}catch{}
    return cacheInspect('readwrite',(store,result)=>{
      if(scope===undefined){store.clear();result(true);return}
      const request=store.openCursor()
      request.onsuccess=()=>{const cursor=request.result;if(!cursor){result(true);return}if(cursor.value.scope===scope)cursor.delete();cursor.continue()}
    },typeof indexedDB==='undefined')
  }
  let migrating
  function migrateLegacy(scopes) {
    if(migrating)return migrating
    migrating=(async()=>{
      const epoch=cacheEpoch,allowed=new Set(scopes.filter(value=>/^historyCacheV2:[a-f0-9]{64}$/.test(value)))
      const result={migrated:0,reclaimed:0,pending:0}
      const keys=Object.keys(localStorage).filter(key=>/^historyCacheV2:[a-f0-9]{64}$/.test(key)||/^(?:historyCache(?:V1)?$|dsh-remote-(?:history|sessions)(?:$|[-:]))/.test(key)).slice(0,100)
      for(const key of keys){
        if(epoch!==cacheEpoch)break
        let raw
        try{raw=localStorage.getItem(key)}catch{result.pending++;continue}
        if(!raw)continue
        if(!allowed.has(key)){
          // Unscoped caches cannot be assigned to a newly selected credential.
          // Keep unknown identities; reclaim only the named pre-V2 global cache.
          if(/^historyCacheV2:/.test(key)){result.pending++;continue}
          try{if(localStorage.getItem(key)===raw){localStorage.removeItem(key);result.reclaimed++}}catch{result.pending++}
          continue
        }
        if(raw.length>5*1024*1024){result.pending++;continue}
        let values
        try{
          if(raw.length>250000&&typeof Worker!=='undefined'){
            values=await new Promise(resolve=>{
              let worker,url,timer
              const done=value=>{clearTimeout(timer);worker?.terminate();if(url)URL.revokeObjectURL(url);resolve(value)}
              try{url=URL.createObjectURL(new Blob(['self.onmessage=e=>{try{self.postMessage(Object.entries(JSON.parse(e.data)).filter(x=>Array.isArray(x[1]?.events)).sort((a,b)=>(b[1].updatedAt||0)-(a[1].updatedAt||0)).slice(0,10))}catch{self.postMessage(null)}}'],{type:'text/javascript'}));worker=new Worker(url);worker.onmessage=e=>done(e.data);worker.onerror=()=>done(null);timer=setTimeout(()=>done(null),3000);worker.postMessage(raw)}catch{done(null)}
            })
          }else values=Object.entries(JSON.parse(raw)).filter(([,value])=>Array.isArray(value?.events)).sort((a,b)=>(b[1].updatedAt||0)-(a[1].updatedAt||0)).slice(0,10)
        }catch{result.pending++;continue}
        if(!values){result.pending++;continue}
        let saved=true
        for(const [id,value]of values){
          if(epoch!==cacheEpoch){saved=false;break}
          if(await cacheLoad(key,id)){result.migrated++;continue}
          if(!await cacheSave(key,id,value)){saved=false;break}
          result.migrated++
        }
        if(saved&&epoch===cacheEpoch)try{
          if(localStorage.getItem(key)===raw){localStorage.removeItem(key);result.reclaimed++}
        }catch{result.pending++}
        else result.pending++
      }
      return result
    })().finally(()=>{migrating=null})
    return migrating
  }
  const api={HistoryView,reconcile,insertSorted,signature,cacheLoad,cacheSave,cacheRemove,cacheClear,cacheCatalog,cacheStats,decodeLegacy,migrateLegacy,WINDOW_SIZE}
  if(typeof module!=='undefined'&&module.exports)module.exports=api
  else root.DshHistory=api
})(typeof window==='undefined'?globalThis:window)
