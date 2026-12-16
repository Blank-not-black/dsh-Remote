'use strict'
const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const { spawn } = require('node:child_process'), { once } = require('node:events')
const http = require('node:http'), { pathToFileURL } = require('node:url')
const { createRequire } = require('node:module')

for (const withIndex of [false, true]) test('installed DSH: official market ' + (withIndex ? 'search and stable pages' : 'service discovery') + ' and durable user images', { skip: !process.env.DSH_TEST_CLI_ROOT, timeout: 45000 }, async t => {
  const marketEntry = createRequire(path.join(process.env.DSH_TEST_CLI_ROOT, 'package.json')).resolve('@deepseek-ai/dsh-plugin-market')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-market-probe-')), output = path.join(home, 'probe.json')
  const index = { format: 1, title: 'Fixture catalog', metadata: { categories: { cost: { title: '费用' } }, labels: {}, sortKeys: {} }, plugins: [0, 1].map(i => ({ name: 'cost-fixture-' + i, title: '费用', metadata: { category: 'cost', keywords: [], labels: [], sortKeys: {} }, versions: [{ version: '1.0.0', publishTimestamp: 1000000, source: { type: 'npm' }, engines: {} }] })) }
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(index)) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => new Promise(resolve => server.close(resolve)))
  const indexes = withIndex ? ['http://127.0.0.1:' + server.address().port + '/index.json'] : []
  const env = { ...process.env, HOME: home, USERPROFILE: home, DSH_HOME: path.join(home, '.dsh'), DSH_REMOTE_FS_ROOT: home, TOKEN: 'market-probe-only', DSH_REMOTE_TOKEN: 'market-probe-only', DSH_REMOTE_AUTOSTART: '0' }
  for (const key of Object.keys(env)) if (/proxy|api[_-]?key|secret/i.test(key)) delete env[key]
  const fixture = path.join(home, 'probe.mjs'), patch = path.join(home, 'patch.json')
  // A self-contained 1×1 PNG keeps the durable-image assertions independent of docs screenshots.
  const fixturePng = path.join(home, 'fixture.png')
  fs.writeFileSync(fixturePng, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  fs.writeFileSync(fixture, `import {writeFileSync,readFileSync} from 'node:fs';import {createMarketAdapter} from ${JSON.stringify(pathToFileURL(path.join(__dirname, '../packages/plugin/market.mjs')).href)};export const inject=['webServer','pluginMarket','sessions','attachments'];export function apply(ctx){const service=ctx.get('pluginMarket');Promise.resolve(service.listIndexes()).then(async indexes=>{
    const adapter=createMarketAdapter(ctx),query={text:'费用',sort:{kind:'relevance'},offset:0,limit:1};const first=${withIndex}?await adapter.search('',query):null;const second=first?.available?await adapter.search('',{...query,offset:1,fetchedAt:first.fetchedAt}):null;
    const image=await ctx.get('attachments').saveImage({data:readFileSync(${JSON.stringify(fixturePng)}),mediaType:'image/png',name:'fixture.png'});
    const { sessionFactory } = await import(${JSON.stringify(pathToFileURL(path.join(__dirname, 'fixtures/installed-session.mjs')).href)})
    const createSession = await sessionFactory(ctx)
    const session = await createSession('preview-image-fixture', {cwd:${JSON.stringify(home)}})
    session.append('user/message',{id:'fixture-user',role:'user',source:{kind:'user'},content:[{type:'image',attachment:image}]},{surfaceOp:'append'});
    await createSession('preview-image-other', {cwd:${JSON.stringify(home)}})
    writeFileSync(${JSON.stringify(output)},JSON.stringify({type:typeof service,methods:['listIndexes','search','setIndexes'].filter(name=>typeof service[name]==='function'),indexes,services:Object.keys(ctx.reflect.props).sort(),image,first,second}));
  }).catch(error=>writeFileSync(${JSON.stringify(output)},JSON.stringify({error:String(error)})))}`)
  fs.writeFileSync(patch, JSON.stringify([{ insert: [
    { id: 'remote-market-official', name: marketEntry.replaceAll('\\', '/'), config: { indexes } },
    { id: 'remote-market-client', name: path.join(__dirname, '../packages/plugin/index.mjs').replaceAll('\\', '/') },
    { id: 'remote-market-probe', name: fixture.replaceAll('\\', '/') },
  ] }]))
  const child = spawn(process.execPath, [path.join(process.env.DSH_TEST_CLI_ROOT, 'lib/bin.js'), '--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let gateway
  t.after(async () => {
    if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
      const closed = once(gateway, 'close'); gateway.kill(); await closed
    }
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close'); child.kill(); await closed
    }
    await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  let logs = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-12000) })
  const deadline = Date.now() + 30000
  while (!fs.existsSync(output) && child.exitCode === null && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(fs.existsSync(output), 'No service probe result: ' + logs.replace(/(token[=:])[^\s&]+/gi, '$1[redacted]'))
  const result = JSON.parse(fs.readFileSync(output))
  t.diagnostic(JSON.stringify(result))
  assert.equal(result.type, 'object'); assert.ok(result.methods.includes('listIndexes')); assert.ok(result.methods.includes('search')); assert.equal(result.indexes.length, indexes.length)
  if (withIndex) {
    assert.equal(result.first?.available, true, JSON.stringify(result.first)); assert.equal(result.first.items[0].name, 'cost-fixture-0'); assert.equal(result.first.nextOffset, 1)
    assert.equal(result.second.items[0].name, 'cost-fixture-1'); assert.equal(result.second.fetchedAt, result.first.fetchedAt); assert.equal(result.second.items[0].installSupported, true)
  }
  let url
  while (!(url = logs.match(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/)?.[0]) && Date.now() < deadline && child.exitCode === null) await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(url)
  const login = await fetch(url, { redirect: 'manual' }), cookie = login.headers.get('set-cookie')?.split(';')[0]
  // DSH 0.3 reads the descriptor from its store. Remote enforces the session
  // boundary by checking history, so verify that boundary via the actual gateway.
  assert.ok(cookie)
  const cookieFile = path.join(home, 'host.cookie')
  fs.writeFileSync(cookieFile, cookie, { mode: 0o600 })
  const reserve = http.createServer()
  await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve))
  const port = reserve.address().port
  await new Promise(resolve => reserve.close(resolve))
  const base = 'http://127.0.0.1:' + port
  gateway = spawn(process.execPath, [path.join(__dirname, '../gateway.js')], {
    cwd: home, windowsHide: true, stdio: 'ignore',
    env: { ...env, HOST: '127.0.0.1', PORT: String(port), DSH_UPSTREAM: new URL(url).origin,
      DSH_REMOTE_DSH_COOKIE_FILE: cookieFile, UPDATE_CHECK_URL: 'http://127.0.0.1:1/update.json' },
  })
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/health')).ok) break } catch {}
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const read = async sessionId => {
    const response = await fetch(base + '/api/session.attachment', {
      method: 'POST', headers: { authorization: 'Bearer ' + env.TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'image-probe', method: 'session.attachment',
        payload: { sessionId, attachment: result.image } }),
    })
    return response.json()
  }
  const attachment = await read('preview-image-fixture')
  assert.equal(attachment.result?.ok, true, JSON.stringify(attachment)); assert.equal(attachment.result.value.attachment.attachmentId, result.image.attachmentId)
  assert.equal(Buffer.from(attachment.result.value.data, 'base64').length, result.image.bytes)
  const other = await read('preview-image-other')
  assert.equal(other.result?.ok, false)
  assert.equal(other.result.error.code, 'session/attachment-not-in-history')
  t.diagnostic('Real durable user image read succeeded; the same image was refused in another session. No model was invoked.')
})
