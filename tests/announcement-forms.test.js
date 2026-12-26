'use strict'
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const forms=require('../public/announcement-forms.js'),{createRealisticStack}=require('./fixtures/realistic-stack.cjs')
const raw={id:'signup',question:'申请试测',questions:[
  {id:'name',type:'text',question:'昵称',maxLength:20},
  {id:'needs',type:'multiple',question:'需要的功能',minSelections:1,maxSelections:2,options:[{id:'files',label:'文件'},{id:'teams',label:'团队'},{id:'chat',label:'对话'}]},
  {id:'os',type:'single',question:'系统',options:[{id:'android',label:'Android'},{id:'other',label:'其他'}]}
]}
const valid={answers:[{questionId:'name',text:' 测试者 '},{questionId:'needs',optionIds:['teams','files']},{questionId:'os',optionIds:['android']}]}
test('mixed form validation is shared with the embedded gateway and normalization is stable',()=>{
 const poll=forms.normalize(raw,'notice');assert.ok(poll);assert.deepEqual(forms.normalize(poll,'notice'),poll)
 const source=fs.readFileSync(path.join(__dirname,'../gateway.js'),'utf8'),from=source.indexOf('function createAnnouncementForms()'),to=source.indexOf('// END EMBEDDED ANNOUNCEMENT FORMS',from)
 const c=vm.createContext({});vm.runInContext(source.slice(from,to)+'\nglobalThis.api=announcementForms',c)
 const result=forms.validate(poll,valid)
 assert.equal(result.answers[0].text,'测试者');assert.deepEqual(result.answers[1].optionIds,['files','teams'])
 assert.deepEqual(JSON.parse(JSON.stringify(c.api.validate(c.api.normalize(raw,'notice'),valid))),result)
 for(const answers of [[],valid.answers.slice(1),[...valid.answers,valid.answers[0]],[...valid.answers,{questionId:'unknown',text:'x'}],valid.answers.map(a=>a.questionId==='needs'?{...a,optionIds:['files','teams','chat']}:a),valid.answers.map(a=>a.questionId==='name'?{...a,text:'x'.repeat(21)}:a)])assert.ok(forms.validate(poll,{answers}).error)
})
test('legacy votes remain compatible and rendered form content is escaped',()=>{
 const poll=forms.normalize({id:'old',question:'Q',options:[{id:'a',label:'A'},{id:'b',label:'B'}]},'notice')
 assert.equal(poll.legacy,true);assert.deepEqual(forms.validate(poll,{optionId:'b'}),{optionId:'b'})
 assert.ok(forms.validate(poll,{optionId:'bad'}).error)
 const hostile=structuredClone(raw);hostile.questions[0].question='<img onerror=x>';hostile.questions[0].placeholder='" autofocus onfocus="bad'
 const html=forms.render(forms.normalize(hostile,'notice'),[{questionId:'name',text:'</textarea><script>x</script>'}])
 assert.match(html,/type="checkbox"/);assert.match(html,/<textarea/);assert.doesNotMatch(html,/<img|<script|<textarea[^>]*"\s+autofocus/)
 assert.equal(forms.encode('n','p',{answers:[{text:'x'.repeat(2001)}]}),null)
})
test('actual gateway validates all questions and preserves a mixed response through the old collector message field',async t=>{
 const stack=await createRealisticStack();t.after(()=>stack.stop())
 fs.writeFileSync(path.join(stack.tmpRoot,'announcements.json'),JSON.stringify({items:[{id:'signup-notice',title:'申请',content:'填写',poll:raw}]}))
 const call=answers=>fetch(stack.base+'/feedback',{method:'POST',headers:{authorization:'Bearer '+stack.token,'content-type':'application/json'},body:JSON.stringify({type:'poll',announcementId:'signup-notice',pollId:'signup',...answers})})
 assert.equal((await call({answers:[]})).status,400)
 assert.equal(stack.records.feedback.length,0)
 const response=await call(valid);assert.equal(response.status,200);assert.equal((await response.json()).ok,true)
 const recorded=stack.records.feedback[0];assert.equal(recorded.answers[0].text,'测试者')
 const message=JSON.parse(recorded.message.slice(5));assert.deepEqual(message.answers,recorded.answers)
})
function submission(fetchImpl, legacy = false) {
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8')
  const poll = forms.normalize(legacy ? { id: 'old', question: 'Q', options: [{ id:'yes', label:'Yes' }, { id:'no', label:'No' }] } : raw, 'notice')
  const item = { id:'notice', poll }, stored = [], seen = [], nodes = new Map(), notices = [], deadlines = []
  let validConnection = true
  function $(id) {
    if (!nodes.has(id)) nodes.set(id, { disabled:false, classList: { toggle() {} } })
    return nodes.get(id)
  }
  const c = vm.createContext({
    state: { announcement:item, localVersion:'0.8.0-rc.3' },
    window: { DshAnnouncementForms: { ...forms, read: () => valid.answers }, confirm: () => false },
    I18N: { lang:'zh' }, AbortSignal: { timeout(ms) { deadlines.push(ms); return AbortSignal.timeout(ms) } },
    crypto: require('node:crypto').webcrypto, DIRECT_POLL_FEEDBACK_URL:'https://collector.invalid/submit',
    document: { querySelector: () => legacy ? {value:'yes'} : null }, $, esc: String,
    captureConnection: () => ({ valid: () => validConnection }), updateBase: () => 'https://gateway.invalid', fetch:fetchImpl,
    announcementVote: () => stored.length ? { option:{label:'saved'} } : null, storeAnnouncementVote: (...a) => stored.push(a),
    markAnnouncementSeen: id => seen.push(id), renderAnnouncementHistory(){}, t:k=>k, toast: n=>notices.push(n)
  })
  vm.runInContext([
    source.slice(source.indexOf('function announcementVoteKey('), source.indexOf('function storeAnnouncementVote(')),
    source.slice(source.indexOf('function renderAnnouncementPoll('), source.indexOf('function renderAnnouncementPagination(')),
    source.slice(source.indexOf('function saveAnnouncementDraft()'), source.indexOf('\nfunction closeAnnouncement('))
  ].join('\n'), c)
  return { c, stored, seen, $, notices, deadlines, invalidate: () => { validConnection = false } }
}
test('form submission coalesces clicks, never marks a switched connection read, and does not send free text to the public fallback',async()=>{
 let done,calls=0
 const ui=submission(()=>{calls++;return new Promise(resolve=>{done=resolve})})
 const pending=ui.c.submitAnnouncementVote();await ui.c.submitAnnouncementVote();assert.equal(calls,1)
 ui.invalidate();done({ok:true,status:200,json:async()=>({ok:true})});await pending;assert.deepEqual(ui.stored,[]);assert.deepEqual(ui.seen,[])
 const rejected=submission(async()=>{calls++;return{status:401,ok:false,json:async()=>({})}})
 const before=calls;await rejected.c.submitAnnouncementVote();assert.equal(calls,before+1);assert.deepEqual(rejected.stored,[])
 const accepted=submission(async()=>({status:200,ok:true,json:async()=>({ok:true})}));await accepted.c.submitAnnouncementVote();assert.equal(accepted.stored.length,1)
})

test('lost confirmation keeps the same locked ballot, never falls through and only retries by choice', async () => {
  for (const legacy of [false, true]) for (const reason of ['timeout', 'upstream', 'bad-receipt']) {
    const posted = []
    const ui = submission(async (url, opts) => {
      posted.push([url, JSON.parse(opts.body)])
      if (posted.length === 1) {
        if (reason === 'timeout') throw new Error('timeout')
        if (reason === 'upstream') return { ok:false, status:502, json:async () => ({uncertain:true}) }
        return { ok:true, status:200, json:async () => { throw new Error('broken connection') } }
      }
      return { ok:true, status:200, json:async () => ({ok:true}) }
    }, legacy)
    await ui.c.submitAnnouncementVote()
    assert.deepEqual(ui.deadlines, [60000])
    assert.equal(posted.length, 1)
    assert.equal(ui.stored.length + ui.seen.length, 0)
    assert.match(ui.$('announcement-poll-status').textContent, /待确认/)
    ui.c.renderAnnouncementPoll(ui.c.state.announcement)
    assert.match(ui.$('announcement-poll-options').innerHTML, legacy ? /checked disabled/ : /测试者/)
    await ui.c.submitAnnouncementVote() // Decline confirmation.
    assert.equal(posted.length, 1)
    ui.c.window.confirm = () => true
    ui.c.window.DshAnnouncementForms.read = () => { throw Error('must replay the original ballot') }
    await ui.c.submitAnnouncementVote()
    await ui.c.submitAnnouncementVote() // Ignore stale click after receipt.
    assert.equal(posted.length, 2)
    assert.match(posted[0][1].pollRequestId, /^[a-f0-9]{32}$/)
    assert.deepEqual(posted[0], posted[1])
    assert.equal(ui.stored.length, 1)
    assert.equal(Object.keys(ui.c.state.announcementDrafts).length, 0)
    assert.doesNotMatch(JSON.stringify([ui.stored,ui.notices]), /测试者/)
  }
})

test('deadline includes the body and a very late response cannot trigger a fallback or discard a draft', async () => {
  const { readWithDeadline } = require('../public/network.js')
  for (const stage of ['headers','body']) {
    let calls = 0, deferred
    const paused = new Promise(resolve => { deferred = resolve })
    const ui = submission(async () => {
      calls++
      if (stage === 'headers') return paused
      return {ok:true,status:200,json:()=>paused}
    },true)
    ui.c.DshNetwork = {readWithDeadline(post, ms) {
      assert.equal(ms,60000)
      return readWithDeadline(post,5)
    }}
    await ui.c.submitAnnouncementVote()
    deferred(stage === 'headers' ? {status:401} : {ok:true})
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.equal(ui.stored.length, 0)
    assert.match(ui.$('announcement-poll-status').textContent,/待确认/)
  }
})

test('definitive rejection keeps editable answers and only legacy votes permit explicit 401 fallback', async () => {
  const ui = submission(async () => ({ok:false,status:429,json:async () => ({error:'rate_limited'})}))
  await ui.c.submitAnnouncementVote()
  assert.match(ui.$('announcement-poll-options').innerHTML, /测试者/)
  assert.doesNotMatch(ui.$('announcement-poll-options').innerHTML, /disabled/)
  assert.equal(ui.$('announcement-poll-submit').disabled,false)
  assert.equal(ui.notices.at(-1),'announcement.voteAgainLater')
  const calls = []
  const old = submission(async (url, opts) => {
    calls.push({url, headers:opts.headers})
    if (calls.length === 1) return {ok:false,status:401}
    return {ok:true,status:200,json:async () => ({ok:true})}
  }, true)
  await old.c.submitAnnouncementVote()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, 'https://collector.invalid/submit')
  assert.equal(calls[1].headers.authorization, undefined)
  assert.equal(old.stored[0][2], 'yes')
})

test('gateway acknowledges a repeated ballot only once, rejects conflicting reuse and still throttles new ballots', async t => {
  const stack = await createRealisticStack()
  t.after(() => stack.stop())
  const id = '1'.repeat(32)
  const send = (pollRequestId = id, optionId = 'files') => fetch(stack.base+'/feedback', {
    method:'POST', headers:{ authorization:'Bearer '+stack.token },
    body:JSON.stringify({type:'poll',announcementId:'test-next-update',pollId:'test-roadmap-poll',optionId,pollRequestId})
  })
  assert.equal((await send('invalid')).status, 400)
  const statuses = await Promise.all([send(),send()].map(r => r.then(value => value.status)))
  assert.ok(statuses.includes(200))
  assert.ok(statuses.every(s => s === 200 || s === 409))
  assert.equal((await send()).status, 200)
  assert.equal((await send(id,'stability')).status, 409)
  assert.equal((await send('2'.repeat(32))).status, 429)
  assert.equal(stack.records.feedback.length, 1)
  assert.equal(stack.records.feedback[0].pollRequestId, id)
})
