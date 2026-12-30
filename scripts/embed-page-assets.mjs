import { writeFileSync } from 'node:fs'
import { readEmbeddedSource } from './read-embedded-source.mjs'

const factory = readEmbeddedSource(new URL('../lib/page-assets.cjs', import.meta.url))
const url = new URL('../gateway.js', import.meta.url)
const current = readEmbeddedSource(url)
const begin = '// BEGIN EMBEDDED PAGE ASSETS', end = '// END EMBEDDED PAGE ASSETS'
const start = current.indexOf(begin), stop = current.indexOf(end)
const code = factory.slice(factory.indexOf('function pageAssetGroups('), factory.indexOf('\nmodule.exports'))
if (start < 0 || stop < start || !code.includes('function pageAssetGroups(') || !code.includes('function combinePageGroup(')) {
  throw Error('Missing page asset factory')
}
const next = current.slice(0, start) + begin + '\n' + code + current.slice(stop)
if (next !== current) {
  if (process.argv.includes('--check')) throw Error('Page asset factory is not synchronized')
  writeFileSync(url, next)
}
