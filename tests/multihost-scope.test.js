'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const path=require('node:path'),fs=require('node:fs'),http=require('node:http'),vm=require('node:vm')
const {createRealisticStack}=require('./fixtures/realistic-stack.cjs')
const clientSource=fs.readFileSync(path.join(__dirname,'../public/operations.js'),'utf8')
const body={method:'session.rename',payload:{sessionId:'session-1',title:'Scoped'}}

function receiptClient(fetch, storage = {}, timer = queueMicrotask) {
  const root = { crypto, fetch, localStorage: {
    getItem: () => storage.rows,
    setItem: (_, raw) => { storage.rows = raw },
  } }
  vm.runInNewContext(clientSource, {window:root,URL,TextEncoder,AbortSignal,setTimeout:timer})
  return root.DshOperations
}
const proofFor = prefix => Response.json({
  receiptScope:prefix.repeat(64),grantRef:'1'.repeat(64),epoch:'scope-test-epoch'
})
const connection = (origin = 'https://one.test', authorization = 'Bearer fixture') => ({
  ...body,url:route=>origin+route,headers:{authorization},scopeEnabled:true,valid:()=>true
})

test('receipt GET rejection after an accepted POST keeps the intent across reloads', async () => {
  for (const status of [401,403,404,409,429]) {
    const storage = {}, calls = []
    const fetch = async (url, options) => {
      if (url.endsWith('?scope=1')) return proofFor('a')
      const query = new URL(url).searchParams
      calls.push([options.method, query.get('id'), query.get('expectedReceiptScope')])
      if (options.method === 'POST') return Response.json({phase:'running'}, {status:202})
      return Response.json({error:status === 404 ? 'operation-not-found' : 'lookup-denied'}, {status})
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const client = receiptClient(fetch, storage)
      await assert.rejects(client.execute(connection()), error => error.operationPending &&
        error.operationId === calls[0][1] && error.receiptMissing === (status === 404))
      assert.equal(client.pending()[0].phase, 'unknown')
      assert.equal(JSON.parse(storage.rows)[0].id, calls[0][1])
    }
    const id = calls[0][1]
    assert.deepEqual(calls,[['POST',id,null],['GET',id,'a'.repeat(64)],['GET',id,'a'.repeat(64)]])
  }
})

test('a definite rejection of the initial POST still clears its receipt', async () => {
  const storage = {}
  const client = receiptClient(async url => url.endsWith('?scope=1') ? proofFor('a')
    : Response.json({error:'operation-target-changed'},{status:409}), storage)
  await assert.rejects(client.execute(connection()), error => error.rpcRejected)
  assert.deepEqual(JSON.parse(storage.rows),[])
})

test('pre-upgrade rows without a grant or hint block manual resubmission on another route only for the matching credential', async () => {
  const hash = value => createHash('sha256').update(value).digest('hex')
  for (const original of ['https://lan.test','']) {
    const id = 'prior-version-0001', calls = []
    const storage = { rows:JSON.stringify([{id, scope:hash(original+'/api/operations\0Bearer fixture'),
      origin:'https://lan.test', intent:hash(JSON.stringify([body.method,body.payload])),
      method:body.method, sessionId:body.payload.sessionId, createdAt:Date.now()}]) }
    const client = receiptClient(async (url, options) => {
      if (url.endsWith('?scope=1')) return proofFor('a')
      calls.push([options.method,new URL(url,'https://lan.test').searchParams.get('id')])
      return Response.json({phase:'complete',result:{ok:true}})
    },storage)
    await assert.rejects(client.execute(connection('https://relay.test')), error => error.operationId === id)
    assert.deepEqual(calls,[])
    await client.execute(connection('https://relay.test','Bearer independent'))
    assert.equal(calls[0][0],'POST')
    assert.notEqual(calls[0][1],id)
    await client.execute(connection(original))
    assert.deepEqual(calls[1],['GET',id])
    assert.deepEqual(JSON.parse(storage.rows),[])
  }
})

test('switching the upstream behind the same URL invalidates pending and in-flight receipt checks', async () => {
  const calls = [], storage = {}, config = connection()
  let selected = 'a', release
  const client = receiptClient(async (url, options) => {
    if (url.endsWith('?scope=1')) return proofFor(selected)
    calls.push([options.method,new URL(url).searchParams.get('expectedReceiptScope')])
    if (options.method === 'POST') return Response.json({phase:'unknown'})
    return new Promise(resolve=>{release=()=>resolve(Response.json({phase:'complete',result:{ok:true}}))})
  },storage)
  await assert.rejects(client.execute(config), error => error.operationPending)
  const [{id}] = client.pending()
  const old = client.check(id)
  selected = 'b'
  await client.restore(config)
  release()
  assert.equal(await old,null)
  assert.equal(client.pending()[0].current,false)
  assert.equal(await client.check(id),null)
  await assert.rejects(client.execute(config), error => error.operationId === id)
  assert.deepEqual(calls,[['POST',null],['GET','a'.repeat(64)]])
  assert.equal(JSON.parse(storage.rows)[0].id,id)
  selected = 'a'
  await client.restore(config)
  const recovered = client.check(id)
  release()
  assert.equal((await recovered).phase,'complete')
  assert.deepEqual(JSON.parse(storage.rows),[])
})

test('a delayed proof cannot reselect an earlier upstream on the same connection',async()=>{
  let release, started
  const waiting = new Promise(resolve=>{started=resolve})
  const client = receiptClient(() => {
    if (release) return proofFor('b')
    return new Promise(resolve=>{release=()=>resolve(proofFor('a'));started()})
  })
  const old = client.restore(connection())
  await waiting
  assert.equal(await client.restore(connection()),'v2:'+'b'.repeat(64))
  release()
  await assert.rejects(old,/connection-changed/)
})

test('recovery uses the original id and only GET across verified routes, never across unproven upstream changes',async()=>{
  let stored,scope='a',grant='1',complete=false
  const calls=[]
  const client=()=>{
    const root={crypto,localStorage:{getItem:()=>stored,setItem:(_,s)=>{stored=s}},fetch:async(url,opts)=>{
      if(url.endsWith('?scope=1'))return Response.json({receiptScope:scope.repeat(64),grantRef:grant.repeat(64),epoch:'scope-test-epoch'})
      const id=new URL(url).searchParams.get('id')
      calls.push([opts.method,id])
      if(opts.method==='POST')assert.equal(JSON.parse(opts.body).expectedReceiptScope,scope.repeat(64))
      return Response.json(complete?{phase:'complete',result:{ok:true}}:{phase:'unknown'})
    }}
    vm.runInNewContext(clientSource,{window:root,URL,TextEncoder,AbortSignal,setTimeout})
    return root.DshOperations
  }
  const config=origin=>({...body,url:p=>origin+p,headers:{authorization:'Bearer fixed-grant'},scopeEnabled:true,valid:()=>true})
  await assert.rejects(client().execute(config('https://lan.test')),e=>e.operationPending)
  assert.doesNotMatch(stored,/fixed-grant|Scoped/)
  scope='b'
  await assert.rejects(client().execute(config('https://relay.test')),e=>e.operationPending)
  assert.equal(calls.length,1)
  grant='2'
  complete=true
  await client().execute(config('https://other.test'))
  assert.notEqual(calls[1][1],calls[0][1])
  scope='a';grant='1'
  await client().execute(config('https://relay.test'))
  assert.deepEqual(calls[2],['GET',calls[0][1]])
  assert.deepEqual(JSON.parse(stored),[])
})

test('unknown legacy receipt blocks a manual duplicate over another route without disclosing the id',async()=>{
  const calls=[],root={crypto,fetch:async(url,o)=>{calls.push(o.method);return Response.json({phase:'unknown'})}}
  vm.runInNewContext(clientSource,{window:root,URL,TextEncoder,AbortSignal,setTimeout})
  for(const host of ['one','two'])await assert.rejects(root.DshOperations.execute({...body,headers:{authorization:'Bearer fixture'},
    valid:()=>true,url:p=>'https://'+host+'.test'+p}),e=>e.operationPending)
  assert.deepEqual(calls,['POST'])
})

test('gateway detaches pending frames, long polls and partially received writes on A-B-A', {timeout:30000},async t=>{
  const s=await createRealisticStack()
  t.after(()=>s.stop())
  const headers={authorization:'Bearer '+s.token,'content-type':'application/json'}
  const read=async route=>(await fetch(s.base+route,{headers})).json()
  const scope=await read('/api/operations?scope=1')
  assert.match(scope.receiptScope,/^[a-f0-9]{64}$/)
  assert.equal((await fetch(s.base+'/api/operations?scope=1')).status,401)
  assert.doesNotMatch(JSON.stringify(await read('/health')),/grantRef|instanceRef/)
  s.dsh.requestApproval()
  const poll='/api/events.poll?kind=mux&pending=1'
  let pending
  for(let i=0;i<80;i++){
    pending=await read(poll)
    if(pending.pending.length)break
    await new Promise(r=>setTimeout(r,25))
  }
  assert.ok(pending.pending.length)
  const cursor=poll+'&since='+pending.latestSeq+'&epoch='+pending.epoch
  const waiting=read(cursor+'&wait=12000')
  const raw=JSON.stringify(body)
  const id='fixture-mid-body-0001'
  const delayed=http.request(s.base+'/api/operations?id='+id,{method:'POST',headers:{...headers,'content-length':Buffer.byteLength(raw)}})
  t.after(()=>delayed.destroy())
  const receipt=new Promise((resolve,reject)=>{
    delayed.on('response',r=>{r.resume();resolve(r.statusCode)})
    delayed.on('error',reject)
  })
  await new Promise(resolve=>delayed.write(raw.slice(0,4),resolve))
  const swap=async port=>{
    const r=await fetch(s.base+'/admin/api/upstream',{method:'POST',headers,body:JSON.stringify({url:'http://127.0.0.1:'+port})})
    assert.equal(r.status,200)
  }
  await new Promise(r=>setTimeout(r,80))
  await swap(1)
  const batch=await waiting
  assert.equal(batch.reset,true)
  assert.notEqual(batch.epoch,pending.epoch)
  assert.deepEqual(batch.pending,[])
  assert.deepEqual(batch.events,[])
  assert.deepEqual(batch.baseline,[])
  assert.notEqual((await read('/api/operations?scope=1')).receiptScope,scope.receiptScope)
  await swap(s.dsh.port)
  delayed.end(raw.slice(4))
  assert.equal(await receipt,409)
  const current=await read('/api/operations?scope=1')
  assert.equal(current.receiptScope,scope.receiptScope)
  assert.notEqual(current.epoch,scope.epoch)
  const r=await fetch(s.base+'/api/operations?id='+id,{method:'POST',headers,
    body:JSON.stringify({...body,expectedEpoch:scope.epoch,expectedReceiptScope:scope.receiptScope})})
  assert.equal(r.status,409)
  assert.equal(s.records.requests.some(r=>r.body?.method===body.method),false)
})
