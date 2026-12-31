import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createPluginCenter, detectProfile } from '../../packages/plugin/plugin-center.mjs'

const [dir, cli] = process.argv.slice(2)
const host = join(dirname(cli), 'index.js'), runtimeDir = resolve(dirname(cli), '../../../..')
// The earlier cost-meter fixtures explicitly exclude DSH 0.3 prereleases.
// Exercise the real compatibility gate, without an allow-version override.
const { version: hostVersion } = JSON.parse(readFileSync(join(runtimeDir, 'package.json'), 'utf8'))
const [initialVersion, nextVersion] = /^0\.[12]\./.test(hostVersion) ? ['1.8.12', '1.9.46'] : ['1.9.114', '1.9.115']
console.log('Desktop host ' + hostVersion + ', isolated dsh-cost-meter ' + initialVersion + ' -> ' + nextVersion)
const ctx = { root: { baseUrl: pathToFileURL(dir + '/').href } }
const profile = detectProfile(ctx, host, { versions: process.versions, argv: [process.execPath, host, runtimeDir, dir] })
assert.equal(profile?.cli, cli); assert.equal(profile?.cliMode, 'desktop')
const center = createPluginCenter(ctx, { profile,
  details: async () => ({ bundle: true }) })
async function waitForWorker(id, action, started) {
  let lastPhase = 'not listed'
  while (Date.now() - started < 120000) {
    const state = await center.inventory(), job = state.operations.find(job => job.id === id)
    if (job) lastPhase = job.phase
    if (job && !['queued', 'running'].includes(job.phase)) {
      const startup = join(dir, '.remote-plugin-center', 'worker-' + id + '.log')
      assert.equal(job.phase, 'complete', job.message + '\n' + job.log + '\n' + (existsSync(startup) ? readFileSync(startup, 'utf8') : ''))
      // The worker saves its final job record before removing its operation lock.
      if (state.busy === false) return { state, job }
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Desktop ' + action + ' did not finish and release its lock in 120s (last phase: ' + lastPhase + ')')
}
async function operation(action) {
  const { revision } = await center.inventory(), id = randomUUID()
  const started = Date.now()
  await center.submit({ id, action, name: 'dsh-cost-meter', ...(['install', 'update'].includes(action) ? { version: initialVersion } : {}), revision })
  const { state } = await waitForWorker(id, action, started)
  console.log('Desktop ' + action + ' complete in ' + (Date.now() - started) + 'ms')
  return state
}
let state = await operation('install')
assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').version, initialVersion)
assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').enabled, true)
state = await operation('disable'); assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').enabled, false)
state = await operation('update'); assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').enabled, false)
{
  const id = randomUUID(), body = { id, action: 'update-all', name: 'all-plugins', targets: [{ name: 'dsh-cost-meter', version: nextVersion }], revision: state.revision }
  const { plan } = await center.preflight(body)
  await center.handle('POST', '/operations', { ...body, preflightKey: plan.key, confirmReleasePolicy: true })
  const { state: updated, job } = await waitForWorker(id, body.action, Date.now())
  assert.equal(job.targets[0].phase, 'complete')
  const item = updated.items.find(item => item.name === 'dsh-cost-meter')
  assert.equal(item.version, nextVersion)
  assert.equal(item.enabled, false)
  console.log('Desktop batch update through real Electron worker passed')
}
state = await operation('enable'); assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').enabled, true)
state = await operation('remove'); assert.equal(state.items.some(item => item.name === 'dsh-cost-meter'), false)
assert.equal(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'), '[]\n')
console.log('Desktop carrier + real detached Electron worker: install/disable/update/enable/remove passed')
