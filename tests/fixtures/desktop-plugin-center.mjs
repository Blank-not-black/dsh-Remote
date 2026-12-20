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
async function operation(action) {
  const state = await center.inventory(), id = randomUUID()
  const started = Date.now()
  await center.submit({ id, action, name: 'dsh-cost-meter', ...(['install', 'update'].includes(action) ? { version: initialVersion } : {}), revision: state.revision })
  // A cold Desktop profile may need several registry requests and an
  // integrity check before the first install. Bound elapsed time, not polls.
  while (Date.now() - started < 120000) {
    const state = await center.inventory(), job = state.operations.find(job => job.id === id)
    if (job && !['queued', 'running'].includes(job.phase)) {
      const startup = join(dir, '.remote-plugin-center', 'worker-' + id + '.log')
      assert.equal(job.phase, 'complete', job.message + '\n' + job.log + '\n' + (existsSync(startup) ? readFileSync(startup, 'utf8') : ''))
      assert.equal(state.busy, false)
      console.log('Desktop ' + action + ' complete in ' + (Date.now() - started) + 'ms')
      return state
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Desktop ' + action + ' did not finish in 120s')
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
  const deadline = Date.now() + 120000
  while (true) {
    state = await center.inventory()
    const job = state.operations.find(job => job.id === id)
    if (job && !['queued', 'running'].includes(job.phase) && !state.busy) {
      assert.equal(job.phase, 'complete', job.message + '\n' + job.log)
      assert.equal(job.targets[0].phase, 'complete')
      assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').version, nextVersion)
      assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').enabled, false)
      console.log('Desktop batch update through real Electron worker passed')
      break
    }
    if (Date.now() >= deadline) throw new Error('Desktop batch worker did not finish in 120s')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}
state = await operation('enable'); assert.equal(state.items.find(item => item.name === 'dsh-cost-meter').enabled, true)
state = await operation('remove'); assert.equal(state.items.some(item => item.name === 'dsh-cost-meter'), false)
assert.equal(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'), '[]\n')
console.log('Desktop carrier + real detached Electron worker: install/disable/update/enable/remove passed')
