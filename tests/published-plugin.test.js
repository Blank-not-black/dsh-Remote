const { test } = require('node:test')
const assert = require('node:assert/strict')
const load = () => import('../scripts/check-published-plugin.mjs')
const url = 'http://127.0.0.1:31293/?token=test-login'
const installed = '└── dsh-remote-plugin@0.9.4\n'
const login = () => new Response(null, { status: 303, headers: {
  'set-cookie': 'session=test-only; HttpOnly; Path=/', location: 'https://unrelated.invalid/'
} })

test('published plugin check logs into DSH and checks the installed version on the same origin', async () => {
  const { verifyMount } = await load()
  const calls = []
  const result = await verifyMount(url, installed, async (target, options) => {
    assert.equal(options.redirect, 'manual')
    calls.push([target.href, options.headers?.cookie])
    return calls.length === 1 ? login() : Response.json({ version: '0.9.4' })
  })
  assert.equal(result, '0.9.4')
  assert.deepEqual(calls, [[url, undefined], ['http://127.0.0.1:31293/remote/version.json', 'session=test-only']])
})

test('published plugin check matches the full compound prerelease', async () => {
  const { verifyMount } = await load()
  const version = '0.10.1-rc.1-dev.6'
  const inspect = actual => verifyMount(url,'dsh-remote-plugin@'+version,
    target => target.href === url ? login() : Response.json({version:actual}))
  assert.equal(await inspect(version),version)
  await assert.rejects(inspect('0.10.1-rc.1'))
})

test('published plugin check refuses non-local hosts, missing sessions and bad mount responses', async () => {
  const { verifyMount } = await load()
  await assert.rejects(verifyMount('http://outside.invalid:8080/', installed, () => assert.fail()), /loopback/)
  await assert.rejects(verifyMount(url, 'other-plugin@0.9.4', () => assert.fail()), /installed/)
  await assert.rejects(verifyMount(url, installed, () => new Response(null, { status: 303 })), /session/)
  for (const [response, error] of [
    [new Response(null, { status: 401 }), /HTTP 401/],
    [new Response(null, { status: 404 }), /HTTP 404/],
    [new Response('<html>login</html>'), /does not match/],
    [Response.json({ version: '0.9.3' }), /does not match/]
  ]) {
    await assert.rejects(verifyMount(url, installed, target => target.href === url ? login() : response), error)
  }
})
