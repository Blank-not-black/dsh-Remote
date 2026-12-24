// The DSH Web profile requires a session, including for /remote/version.json.
// Keep the one-time startup URL and cookie out of arguments and CI output.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

export async function verifyMount(startup, installed, request = fetch) {
  const expected = stripVTControlCharacters(installed).match(/\bdsh-remote-plugin@(\d+\.\d+\.\d+(?:-rc\.\d+(?:-dev\.\d+)?)?)(?![\w.-])/)?.[1]
  if (!expected) throw new Error('Cannot determine the plugin version installed by DSH')
  const url = new URL(startup)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new Error('Expected a loopback DSH Web startup URL')
  }
  const options = { redirect: 'manual', signal: AbortSignal.timeout(15000) }
  const login = await request(url, options)
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  await login.body?.cancel()
  if (login.status !== 303 || !cookie) throw new Error('DSH Web login did not establish a session (HTTP ' + login.status + ')')
  const mounted = await request(new URL('/remote/version.json', url), { ...options, headers: { cookie } })
  if (mounted.status !== 200) throw new Error('Plugin mount returned HTTP ' + mounted.status)
  const info = await mounted.json().catch(() => null)
  if (info?.version !== expected) throw new Error('Mounted plugin version does not match the DSH installation')
  return expected
}

async function main(log, installed) {
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    const startup = stripVTControlCharacters(readFileSync(log, 'utf8')).match(/http:\/\/127\.0\.0\.1:\d+\/\S+(?=\s)/)?.[0]
    if (startup) {
      const version = await verifyMount(startup, readFileSync(installed, 'utf8'))
      console.log('Authenticated DSH Web plugin mount OK, version ' + version)
      return
    }
    await delay(500)
  }
  throw new Error('DSH Web did not report its loopback startup URL in time')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2], process.argv[3]).catch(error => {
    // Only our status messages are safe. Native fetch errors may include URLs.
    console.error(/^(Cannot determine|Expected a loopback|DSH Web|Plugin mount|Mounted plugin)/.test(error.message)
      ? error.message : 'Unable to verify the local DSH Web session')
    process.exitCode = 1
  })
}
