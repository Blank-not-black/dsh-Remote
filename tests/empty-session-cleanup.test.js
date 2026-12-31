const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

test('an archive refresh cannot close a different host or reopened session with the same ID',async()=>{
  const source=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8')
  const start=source.indexOf('async function confirmArchiveSession(')
  for(const change of ['host','reopen','none']){
    const calls=[],state={current:'same',history:{}}
    let valid=true
    const c={state,archivePendingSessionId:'same',$:()=>({}),toast(){},t:x=>x,
      captureConnection:()=>({valid:()=>valid}),safeRpc:async()=>true,closeArchiveConfirm(){},
      refreshSessions:async()=>{if(change==='host')valid=false;if(change==='reopen')state.history={}},
      closeSession:options=>calls.push(options)}
    vm.runInNewContext(source.slice(start,source.indexOf('\n}',start)+2),c)
    assert.equal(calls.length,0)
    await c.confirmArchiveSession()
    assert.equal(calls.length,change==='none'?1:0)
    if(calls.length)assert.equal(calls[0].archived,true)
  }
})

for (const file of ['public/app.js', 'public/desktop/desktop.js']) {
  test(`${file}: only archive confirmed empty sessions, retain drafts, activity and failed reads`, async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    const code = source.slice(source.indexOf('const emptySessionCleanup'), source.indexOf('async function openSession'))
    for (const scenario of ['empty', 'message', 'unknown', 'draft', 'image', 'running', 'queue', 'sending', 'race', 'failure']) {
      const calls = []
      const session = { sessionId: 's', running: scenario === 'running' }
      const state = { current: 's', server: 'host', byId: new Map([['s', session]]), queues: {}, sessionActivity: new Set(), pendingPrompts: new Set(), composerImages: [] }
      if (scenario === 'image') state.composerImages.push({})
      if (scenario === 'queue') state.queues.s = [{}]
      if (scenario === 'sending') state.pendingPrompts.add('s')
      const c = {
        captureConnection:()=>({valid:()=>true}),
        state, $: () => ({ value: scenario === 'draft' ? 'unfinished' : '' }),
        refreshSessions: async () => calls.push('refresh'),
        rpc: async method => {
          calls.push(method)
          if (method === 'workspace.archiveSession') return { archivedSessionIds: ['s'] }
          if (scenario === 'failure') throw Error('offline')
          if (scenario === 'race') state.pendingPrompts.add('s')
          if (scenario === 'unknown') return {}
          return { events: [{ event: { type: scenario === 'message' ? 'user/message' : 'permission/preset' } }], hasMore: false }
        },
      }
      vm.createContext(c); vm.runInContext(code, c)
      assert.equal(await c.archiveEmptySessionOnLeave('s'), scenario === 'empty', scenario)
      assert.equal(calls.includes('workspace.archiveSession'), scenario === 'empty', scenario)
    }
  })
}
