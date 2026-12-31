/* Preserve the standalone gateway: embed the tested LAN factory at sync time. */
import { writeFileSync } from 'node:fs'
import { readEmbeddedSource } from './read-embedded-source.mjs'
const source = readEmbeddedSource(new URL('../lib/lan-pairing.cjs', import.meta.url))
const policy = readEmbeddedSource(new URL('../packages/plugin/lan-addresses.cjs', import.meta.url))
const addresses = policy.slice(policy.indexOf('function configuredAdvertisedHosts('), policy.indexOf('\nmodule.exports'))
const factory = source.slice(source.indexOf('function createLanPairing('), source.indexOf('\nmodule.exports'))
const url = new URL('../gateway.js', import.meta.url), current = readEmbeddedSource(url)
const begin = '// BEGIN EMBEDDED LAN PAIRING', end = '// END EMBEDDED LAN PAIRING'
const entry = readEmbeddedSource(new URL('../lib/public-entry.cjs', import.meta.url))
const parser = entry.slice(entry.indexOf("const net = require("), entry.indexOf('function safeParsePublicEntry(')).trim()
if (!parser.includes('function parsePublicEntry(')) throw Error('Missing public origin validator')
const origin = 'const parseManualOrigin = (() => {\n' + parser + '\nreturn parsePublicEntry\n})()'
const block = `${begin}\n${addresses}\n${factory}\n${origin}\n${end}`
const next = current.includes(begin) ? current.slice(0, current.indexOf(begin)) + block + current.slice(current.indexOf(end) + end.length)
  : current.replace('function newAccessToken()', () => block + '\n\nfunction newAccessToken()')
if (process.argv.includes('--check')) {
  if (next !== current) { console.error('LAN pairing factory is not synchronized'); process.exitCode = 1 }
} else if (next !== current) writeFileSync(url, next)
