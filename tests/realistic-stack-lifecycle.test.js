'use strict'
// Setup-failure regression for tests/fixtures/realistic-stack.cjs: each scenario
// runs in a spawnSync child with its own HOME/TMP tree and emits one JSON result.
// The controller asserts it; finally only removes the tree this test created.
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const FIXTURE = path.join(__dirname, 'fixtures', 'realistic-stack.cjs')
const TOKEN = 'lifecycle-fault-token-7f3c9a'

const CHILD = `
const fs=require('node:fs')
const fixture=require(process.env.FIXTURE)
const gateway=[
  "const fs=require('node:fs')",
  "const nl=String.fromCharCode(10)",
  "const seq=String(process.env.EXIT_SEQUENCE||'42').split(',').map(Number)",
  "let n=0;try{n=fs.readFileSync(process.env.STARTS,'utf8').split(nl).filter(Boolean).length}catch{}",
  "fs.appendFileSync(process.env.STARTS,JSON.stringify({n:n+1,PORT:process.env.PORT})+nl)",
  "console.error('synthetic gateway token='+process.env.TOKEN)",
  "process.exit(seq[Math.min(n,seq.length-1)])",
].join(String.fromCharCode(10))
let root=null
const emit=(value)=>process.stdout.write(JSON.stringify(value))
;(async()=>{
  try{
    const stack=await fixture.createRealisticStack({
      token:process.env.TOKEN,
      gatewayNodeArgs:['-e',gateway],
      gatewayEnvironment(tmp){
        root=tmp
        fs.writeFileSync(process.env.ROOT_FILE,tmp)
        if(process.env.SCENARIO==='environment-throw')throw new Error('injected gatewayEnvironment failure')
      },
    })
    emit({ok:true,root})
    await stack.stop()
  }catch(err){
    emit({ok:false,root,message:String(err&&err.message||err),exitCode:err&&err.exitCode,stack:String(err&&err.stack||'')})
  }
})()
`

function scenarioEnv(root, scenario, exitSequence) {
  const env = {
    ...process.env, HOME: root, USERPROFILE: root, DSH_REMOTE_FS_ROOT: root, TMPDIR: root, TEMP: root, TMP: root,
    TOKEN, FIXTURE, SCENARIO: scenario, EXIT_SEQUENCE: exitSequence,
    ROOT_FILE: path.join(root, 'fixture-root.txt'), STARTS: path.join(root, 'gateway-starts.jsonl'),
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '*',
  }
  for (const key of ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'NODE_USE_ENV_PROXY', 'NODE_OPTIONS']) delete env[key]
  return env
}

function runScenario(scenario, exitSequence = '42') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lifecycle-'))
  try {
    const child = spawnSync(process.execPath, ['-e', CHILD], {
      cwd: __dirname, env: scenarioEnv(root, scenario, exitSequence), encoding: 'utf8',
      timeout: 12000, killSignal: 'SIGKILL', windowsHide: true,
    })
    let result = null
    try { result = JSON.parse(String(child.stdout || '').trim()) } catch {}
    const startsFile = path.join(root, 'gateway-starts.jsonl')
    const starts = fs.existsSync(startsFile)
      ? fs.readFileSync(startsFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
      : []
    const recordedRoot = result && result.root
    const relative = recordedRoot ? path.relative(root, recordedRoot) : ''
    return {
      status: child.status, signal: child.signal, result, starts,
      tokenLeaked: (String(child.stdout || '') + String(child.stderr || '') + JSON.stringify(result || {})).includes(TOKEN),
      fixtureRootInside: !!relative && !relative.startsWith('..') && !path.isAbsolute(relative),
      fixtureRootRemoved: !!recordedRoot && !fs.existsSync(recordedRoot),
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function exitCodeOf(result) {
  if (!result) return null
  if (Number(result.exitCode) === 42) return 42
  const text = String(result.message || '') + '\n' + String(result.stack || '')
  if (/\b(?:exit\s*code|exitCode|code)\s*[=:]?\s*42\b/i.test(text)) return 42
  return /\bexit(?:ed)?\s+(?:with\s+)?(?:code\s+)?42\b/i.test(text) ? 42 : null
}

function assertCommon(obs, label) {
  assert.equal(obs.status, 0, `${label}: isolated child must exit normally`)
  assert.equal(obs.signal, null, `${label}: isolated child must not be killed`)
  assert.ok(obs.result, `${label}: isolated child must emit a structured result`)
  assert.equal(obs.result.ok, false, `${label}: fixture must reject`)
  assert.equal(obs.tokenLeaked, false, `${label}: token must not leak`)
  assert.equal(obs.fixtureRootInside, true, `${label}: fixture root must stay in the harness`)
  assert.equal(obs.fixtureRootRemoved, true, `${label}: fixture root must be removed`)
}

function assertGatewayFailure(obs, label, startCount) {
  assertCommon(obs, label)
  assert.match(String(obs.result.message), /^gateway failed to become healthy/, `${label}: health error prefix`)
  assert.equal(exitCodeOf(obs.result), 42, `${label}: final gateway exit code 42`)
  if (startCount !== undefined) assert.equal(obs.starts.length, startCount, `${label}: expected ${startCount} gateway starts`)
}

test('setup failure: gateway exits 42 before health', () => {
  assertGatewayFailure(runScenario('gateway-exit'), 'early exit')
})

test('setup failure: gatewayEnvironment throws', () => {
  const obs = runScenario('environment-throw')
  assertCommon(obs, 'environment throw')
  assert.match(String(obs.result.message), /injected gatewayEnvironment failure/)
  assert.equal(obs.starts.length, 0, 'environment throw: gateway must not start')
})

test('setup failure: first port conflict retries once, final error is 42', () => {
  const obs = runScenario('port-conflict', '78,42')
  assertGatewayFailure(obs, 'port conflict', 2)
  assert.deepEqual(obs.starts.map(start => start.n), [1, 2])
  assert.ok(obs.starts.every(start => start.PORT !== undefined), 'each start records PORT')
})
