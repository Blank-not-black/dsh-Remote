const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');const id='a'.repeat(64)
test('same-origin chat download resolves the gateway URL and preserves header authentication',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');let click,requested,download;
 const control={dataset:{dshAttachment:id,dshFileName:'report.txt'},closest(){return this},getAttribute(){return null},setAttribute(){},removeAttribute(){}};
 const target={addEventListener(_,fn){click=fn},contains:()=>true};
 const window={location:{href:'http://gateway.example/'},NativeFile:{downloadToDownloads:(...args)=>{download=args}}};
 const c=vm.createContext({window,URL,AbortSignal,fetch:async(url,options)=>{requested={url:url.href,options};return {ok:true}}});
 vm.runInContext(fs.readFileSync('public/chat-files.js','utf8'),c);
 window.DshChatFiles.bind(target,()=>({server:'',sessionId:'S',token:'fixture',native:true,valid:()=>true,headers:{authorization:'Bearer fixture'},notice(){}}));
 await click({target:control,preventDefault(){}});
 assert.match(requested.url,/^http:\/\/gateway.example\/remote\/api\/session-file\?/);assert.equal(requested.options.headers.authorization,'Bearer fixture');assert.equal(download[0],requested.url);assert.equal(download[2],'fixture');assert.doesNotMatch(download[0],/token=/);
})
test('attachment download proves session membership, streams exact bytes, and refuses client paths',async t=>{const {serveSessionFile}=await import('../packages/plugin/session-file.mjs');let reads=0;const bytes=Buffer.from('download fixture'),ref={attachmentId:id,name:'report.txt',bytes:bytes.length},ctx={get:name=>name==='sessionController'?{inspect:async sessionId=>({events:sessionId==='S'?[{type:'assistant/message',data:{message:{content:[{type:'file',attachment:ref}]}}}]:[]})}:{async *readFileStream(found){assert.deepEqual(found,ref);reads++;yield bytes}}};const server=http.createServer((req,res)=>void serveSessionFile(ctx,req,res,new URL(req.url,'http://host')));await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port+'/?sessionId=S&attachmentId='+id;let response=await fetch(base,{method:'HEAD'});assert.equal(response.status,200);assert.equal(reads,0);response=await fetch(base);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);assert.match(response.headers.get('content-disposition'),/attachment/);assert.equal((await fetch(base.replace('sessionId=S','sessionId=OTHER'))).status,404);assert.equal((await fetch(base+'&path=/private')).status,400);assert.equal((await fetch(base,{method:'POST'})).status,405)})
test('file links and file blocks never interpolate host markup or treat an attachment ID as a path',()=>{const ui=require('../public/chat-files.js'),md=require('../public/md.js');assert.equal(ui.pathOf('https://evil.invalid/file'),'');assert.equal(ui.pathOf('file://remote/private'),'');assert.equal(ui.pathOf('a'.repeat(64)),'');assert.equal(ui.pathOf('file:///C:/work/report.pdf'),'C:/work/report.pdf');assert.match(md('[报告](/work/report.pdf)',{fileLinks:true}),/data-dsh-file-path/);const html=ui.render({attachment:{attachmentId:id,name:'<img src=x onerror=bad>.txt',bytes:42}});assert.doesNotMatch(html,/<img/);assert.match(html,/data-dsh-attachment/);assert.match(html,/42/);assert.doesNotMatch(ui.render({attachment:{name:'missing.txt'}}),/<button/)})
test('relative chat links require the session working directory and never alter skill Markdown',()=>{const ui=require('../public/chat-files.js'),md=require('../public/md.js');assert.equal(ui.pathOf('./report.pdf'),'');assert.equal(ui.pathOf('./report.pdf','D:/work'),'D:/work/./report.pdf');assert.match(md('[报告](./report.pdf)',{fileLinks:true}),/data-dsh-file-path/);assert.doesNotMatch(md('[技能文档](/work/SKILL.md)'),/data-dsh-file-path/);assert.doesNotMatch(md('[bad](javascript:alert)',{fileLinks:true}),/<a/)})

test('ordinary relative links, Chinese names and spaces download relative to the session, without accepting URI schemes or IDs',()=>{
 const ui=require('../public/chat-files.js'),md=require('../public/md.js')
 for(const path of ['团队/功能差异表.md','报告.docx','团队/报告 文件.pdf']){
  assert.equal(ui.pathOf(path),'');assert.equal(ui.pathOf(path,'D:/work'),'D:/work/'+path)
  assert.match(md('[文件]('+path+')',{fileLinks:true}),/data-dsh-file-path/)
  assert.match(ui.render({path,name:'文件'}),/data-dsh-file-path/)
 }
 assert.match(md('[文件](团队/报告%20文件.pdf)',{fileLinks:true}),/报告 文件\.pdf/)
 assert.match(md('[文件](<团队/报告 文件.pdf>)',{fileLinks:true}),/data-dsh-file-path="团队\/报告 文件.pdf"/)
 for(const path of ['https://host/report.pdf','data:text/plain,report.pdf','javascript:report.pdf','//host/report.pdf','\\\\host\\report.pdf','a'.repeat(64)])assert.equal(ui.pathOf(path,'D:/work'),'')
 for(const path of ['javascript:report.pdf','data:text/plain,report.pdf','//host/report.pdf','report.pdf%00'])assert.doesNotMatch(md('[文件]('+path+')',{fileLinks:true}),/data-dsh-file-path/)
 const injected=md('[文件](report%22%20onclick=%22bad.pdf)',{fileLinks:true})
 assert.doesNotMatch(injected,/" onclick=/);assert.match(injected,/&quot;/)
})

function downloadFixture({native={},responses=[{ok:true,status:200}],valid=()=>true}={}){
 const fs=require('node:fs'),vm=require('node:vm');let click;const requests=[],notices=[]
 const attributes=new Map(),control={textContent:'下载文件',dataset:{dshFilePath:'团队/报告.pdf',dshFileName:'报告.pdf'},closest(){return this},getAttribute:k=>attributes.get(k),setAttribute:(k,v)=>attributes.set(k,v),removeAttribute:k=>attributes.delete(k)}
 const target={addEventListener(_,fn){click=fn},contains:()=>true}
 const window={location:{href:'http://gateway/'},NativeFile:native}
 const context=vm.createContext({window,URL,AbortSignal,setTimeout:fn=>{fn();return 1},fetch:async(url,options)=>{requests.push({url:url.href,options});return responses.shift()}})
 vm.runInContext(fs.readFileSync('public/chat-files.js','utf8'),context)
 window.DshChatFiles.bind(target,()=>({server:'',sessionId:'S',cwd:'/work',token:'fixture',native:true,valid,headers:{authorization:'Bearer fixture'},notice:(...args)=>notices.push(args)}))
 return {control,requests,notices,attributes,click:()=>click({target:control,preventDefault(){}})}
}
test('native downloads wait for system completion, expose failures and permit retry',async()=>{
 let calls=0,phases=[{phase:'paused'},{phase:'complete',name:'报告.pdf'}]
 const h=downloadFixture({native:{downloadToDownloads(){calls++;return '17'},getFileDownloadStatus:()=>JSON.stringify(phases.shift())},responses:[{ok:true,status:200},{ok:true,status:200}]})
 await h.click();assert.equal(calls,1);assert.match(h.control.textContent,/下载完成/);assert.equal(h.attributes.has('aria-busy'),false)
 assert.match(h.notices.at(-1)[0],/下载完成.*报告/)
 phases=[{phase:'error',error:'手机存储空间不足'}];await h.click();assert.equal(calls,2);assert.equal(h.notices.at(-1)[1],'err');assert.match(h.notices.at(-1)[0],/存储空间/)
})
test('attachment fallback uses only an explicit path and never bypasses a forbidden response',async()=>{
 const downloaded=[],h=downloadFixture({native:{downloadToDownloads:(...args)=>downloaded.push(args)},responses:[{ok:false,status:503},{ok:true,status:200}]})
 h.control.dataset.dshAttachment=id;await h.click();assert.equal(h.requests.length,2);assert.match(h.requests[1].url,/\/fs\/file/);assert.equal(new URL(h.requests[1].url).searchParams.get('path'),'/work/团队/报告.pdf');assert.equal(downloaded.length,1)
 const denied=downloadFixture({responses:[{ok:false,status:403}]});denied.control.dataset.dshAttachment=id;await denied.click();assert.equal(denied.requests.length,1);assert.match(denied.notices[0][0],/不允许/)
 const missing=downloadFixture({responses:[{ok:false,status:503}]});missing.control.dataset.dshAttachment=id;delete missing.control.dataset.dshFilePath;await missing.click();assert.equal(missing.requests.length,1);assert.match(missing.notices[0][0],/更新主机插件/)
})
test('a late preflight after switching sessions cannot enqueue a file download',async()=>{
 let valid=true,resolve,downloads=0
 const h=downloadFixture({native:{downloadToDownloads:()=>downloads++},responses:[new Promise(r=>resolve=r)],valid:()=>valid})
 const pending=h.click();valid=false;resolve({ok:true,status:200});await pending;assert.equal(downloads,0)
})

test('inline image blocks without a host-side name download with a media-type extension', async t=>{
 const {serveSessionFile}=await import('../packages/plugin/session-file.mjs')
 const bytes=Buffer.from('image-fixture'),ref={attachmentId:'sha256:'+id,mediaType:'image/jpeg',bytes:bytes.length}
 let reads=0
 const ctx={get:name=>name==='sessionController'?{inspect:async sessionId=>({events:sessionId==='S'?[{type:'assistant/message',data:{message:{content:[{type:'image',attachment:ref}]}}}]:[]})}:{async readImage(found){assert.equal(found,ref);reads++;return {data:bytes}}}}
 const server=http.createServer((req,res)=>void serveSessionFile(ctx,req,res,new URL(req.url,'http://host')))
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)))
 const url='http://127.0.0.1:'+server.address().port+'/?sessionId=S&attachmentId='+id
 assert.equal((await fetch(url.replace('sessionId=S','sessionId=OTHER'))).status,404)
 assert.equal((await fetch(url,{method:'HEAD'})).status,200)
 assert.equal(reads,0)
 const res=await fetch(url)
 assert.equal(res.status,200);assert.deepEqual(Buffer.from(await res.arrayBuffer()),bytes)
 assert.equal(reads,1)
 assert.match(res.headers.get('content-disposition'),/image-[a-f0-9]{8}\.jpg/)
 assert.match(require('../public/chat-files.js').render({attachment:{attachmentId:'sha256:'+id,name:'report.txt'}}),new RegExp('data-dsh-attachment="'+id+'"'))
})

test('the gateway preserves the authorized file length for a prefixed DSH reference', async t => {
 const { serveSessionFile } = await import('../packages/plugin/session-file.mjs')
 const { createRealisticStack } = require('./fixtures/realistic-stack.cjs')
 const bytes = Buffer.from('prefixed attachment')
 const digest = require('node:crypto').createHash('sha256').update(bytes).digest('hex')
 const ref = { attachmentId: `sha256:${digest}`, name: '报告.txt', bytes: bytes.length }
 const ctx = { get: name => name === 'sessionController' ? {
  async inspect(sessionId) {
   return { events: sessionId === 'S' ? [{ type: 'user/message', data: { content: [{ type: 'file', attachment: ref }] } }] : [] }
  },
 } : {
  async *readFileStream(found) {
   assert.equal(found, ref)
   yield bytes
  },
 } }
 const stack = await createRealisticStack({
  sessionFile(req, res) { return serveSessionFile(ctx, req, res, new URL(req.url, 'http://host')) },
 })
 t.after(() => stack.stop())
 const route = `${stack.base}/remote/api/session-file?attachmentId=${digest}&sessionId=`
 const headers = { authorization: 'Bearer ' + stack.token }
 const head = await fetch(route + 'S', { method: 'HEAD', headers })
 assert.equal(head.status, 200)
 assert.equal(head.headers.get('content-length'), String(bytes.length))
 const response = await fetch(route + 'S', { headers })
 assert.equal(response.status, 200)
 assert.equal(response.headers.get('content-length'), String(bytes.length))
 assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
 assert.equal((await fetch(route + 'OTHER', { headers })).status, 404)
 assert.equal((await fetch(route + 'S')).status, 401)
})

test('native chat-image saves anchor on the gateway origin and send bare attachment ids', async ()=>{
 const fs=require('node:fs'),vm=require('node:vm')
 const source=fs.readFileSync('public/app.js','utf8'),start=source.indexOf('async function saveChatImage('),end=source.indexOf('function fsAuthError(',start)
 assert.ok(start>=0&&end>start,'saveChatImage slice is missing')
 const save=async attachmentId=>{
  let downloaded
  const context=vm.createContext({state:{token:'fixture',current:'S'},captureConnection:()=>({server:'http://gateway.example:8787',valid:()=>true}),chatImageRequest:()=>null,chatImageFilename:()=>'image.png',CAP:{isNativePlatform:()=>true},location:{href:'https://localhost/'},window:{NativeFile:{downloadToDownloads:(...args)=>{downloaded=args}}},toast:()=>{},t:()=>'',URL})
  vm.runInContext(source.slice(start,end),context)
  await context.saveChatImage({kind:'attachment',attachmentId,sessionId:'S',name:'image.png',mediaType:'image/png'})
  return downloaded
 }
 const plain=await save('a'.repeat(64))
 assert.ok(plain,'native download was not invoked')
 assert.match(plain[0],/^http:\/\/gateway\.example:8787\/remote\/api\/session-file\?/)
 const url=new URL(plain[0])
 assert.equal(url.searchParams.get('sessionId'),'S')
 assert.equal(url.searchParams.get('attachmentId'),'a'.repeat(64))
 assert.equal(plain[1],'image.png');assert.equal(plain[2],'fixture');assert.doesNotMatch(plain[0],/token=|localhost/)
 const prefixed=await save('sha256:'+'b'.repeat(64))
 assert.ok(prefixed)
 assert.equal(new URL(prefixed[0]).searchParams.get('attachmentId'),'b'.repeat(64))
})

test('session-file accepts one optional sha256 prefix for files and images without widening scope or references', async t=>{
 const {serveSessionFile}=await import('../packages/plugin/session-file.mjs')
 const bytes=Buffer.from('contract-fixture')
 const refs={
  bareFile:{attachmentId:id,name:'bare.txt',bytes:bytes.length},
  prefixedFile:{attachmentId:'sha256:'+'b'.repeat(64),name:'prefixed.txt',bytes:bytes.length},
  bareImage:{attachmentId:'c'.repeat(64),mediaType:'image/png',bytes:bytes.length},
  prefixedImage:{attachmentId:'sha256:'+'d'.repeat(64),mediaType:'image/jpeg',bytes:bytes.length},
  doublePrefixed:{attachmentId:'sha256:sha256:'+'e'.repeat(64),name:'double.txt',bytes:bytes.length},
 }
 const events={
  S:[{type:'user/message',data:{content:[{type:'file',attachment:refs.bareFile}]}}],
  P:[{type:'user/message',data:{content:[{type:'file',attachment:refs.prefixedFile}]}}],
  I:[{type:'assistant/message',data:{message:{content:[{type:'image',attachment:refs.bareImage}]}}}],
  J:[{type:'assistant/message',data:{message:{content:[{type:'image',attachment:refs.prefixedImage}]}}}],
  D:[{type:'user/message',data:{content:[{type:'file',attachment:refs.doublePrefixed}]}}],
 }
 const reads=[]
 const ctx={get:name=>name==='sessionController'?{inspect:async sessionId=>({events:events[sessionId]||[]})}:{
  async *readFileStream(found){assert.ok(found===refs.bareFile||found===refs.prefixedFile);reads.push(['file',found]);yield bytes},
  async readImage(found){assert.ok(found===refs.bareImage||found===refs.prefixedImage);reads.push(['image',found]);return {data:bytes}},
 }}
 const server=http.createServer((req,res)=>void serveSessionFile(ctx,req,res,new URL(req.url,'http://host')))
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)))
 const base='http://127.0.0.1:'+server.address().port+'/?sessionId='
 const download=(sessionId,attachmentId,init)=>fetch(base+sessionId+'&attachmentId='+attachmentId,init)
 for(const [sessionId,ref] of [['S',refs.bareFile],['P',refs.prefixedFile],['I',refs.bareImage],['J',refs.prefixedImage]]){
  const response=await download(sessionId,ref.attachmentId.replace(/^sha256:/,''))
  assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)
 }
 assert.deepEqual(reads,[['file',refs.bareFile],['file',refs.prefixedFile],['image',refs.bareImage],['image',refs.prefixedImage]])
 assert.equal((await download('P',refs.prefixedFile.attachmentId.replace(/^sha256:/,''),{method:'HEAD'})).status,200)
 assert.equal(reads.length,4)
 for(const [sessionId,attachmentId] of [['S',refs.prefixedFile.attachmentId.replace(/^sha256:/,'')],['P','f'.repeat(64)],['I',refs.bareFile.attachmentId],['X',refs.bareFile.attachmentId],['D','e'.repeat(64)]]){
  const response=await download(sessionId,attachmentId);assert.equal(response.status,404);await response.arrayBuffer()
 }
 for(const bad of ['sha256:'+id,id.toUpperCase(),'a'.repeat(65),'not-an-id']){
  const response=await download('S',bad);assert.equal(response.status,400);await response.arrayBuffer()
 }
})

test('legacy page requires one exact session cursor for every page and never activates the session', async t => {
  const { serveSessionFile } = await import('../packages/plugin/session-file.mjs')
  const ref = { attachmentId: 'sha256:' + id, name: 'sample.txt', bytes: 2 }
  const calls = []
  let reads = 0
  const controller = {
    async projections({ sessionId }, signal) {
      calls.push(['baseline', sessionId])
      assert.equal(signal.aborted, false)
      if (sessionId === 'missing') return null
      if (sessionId === 'failed') throw Error('host unavailable')
      if (sessionId === 'empty') return { kind: 'sequenced', asOfSeq: -1 }
      if (sessionId === 'cached') return { kind: 'cached', asOfSeq: 90 }
      if (sessionId === 'migration') return { kind: 'migration-required' }
      return { kind: 'sequenced', asOfSeq: 18 }
    },
    async inspect() { throw Error('no fallback to live inspection') },
    async page({ address, beforeSeq, throughSeq }, signal) {
      assert.equal(signal.aborted, false)
      calls.push(['page', address.sessionId, throughSeq, beforeSeq])
      if (throughSeq !== 18) throw Error('throughSeq required')
      if (beforeSeq === undefined) return { records: [{ event: { seq: 10 } }], cursor: 90, hasMore: true }
      const content = address.sessionId === 'S' ? [{ type: 'file', attachment: ref }] : []
      return { records: [{ event: { type: 'user/message', seq: 2, data: { content } } }] }
    }
  }
  const ctx = { get: name => name === 'sessionController' ? controller : {
    async *readFileStream(found) { assert.equal(found, ref); reads++; yield Buffer.from('ok') }
  } }
  const server = http.createServer((req, res) => void serveSessionFile(ctx, req, res, new URL(req.url, 'http://host')))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const load = sid => fetch('http://127.0.0.1:' + server.address().port + '/?sessionId=' + sid + '&attachmentId=' + id)
  assert.equal(await (await load('S')).text(), 'ok')
  assert.deepEqual(calls, [['baseline', 'S'], ['page', 'S', 18, undefined], ['page', 'S', 18, 10]])
  assert.equal((await load('other')).status, 404)
  const prior = calls.length
  for (const sid of ['missing', 'empty', 'cached', 'migration']) assert.equal((await load(sid)).status, 404)
  assert.equal((await load('failed')).status, 502)
  assert.ok(calls.slice(prior).every(call => call[0] === 'baseline'))
  controller.events = async request => {
    assert.equal(request.throughSeq, undefined)
    return { records: [{ event: { type: 'user/message', data: { content: [{ type: 'file', attachment: ref }] } } }] }
  }
  assert.equal(await (await load('failed')).text(), 'ok')
  assert.equal(reads, 2)
})
