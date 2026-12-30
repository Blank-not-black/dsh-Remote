// Build a portable skill from a fixed set of public files. Never walk a user
// library or include drafts, exported skins, local paths or profile data.
import { readFileSync, writeFileSync } from 'node:fs'
import { official } from './official-skins.mjs'
import { buildZip } from '../packages/plugin/dshui-archive.mjs'

const dir = new URL('../packages/plugin/skills/dsh-remote-skin/', import.meta.url)
const web = new URL('../public/skins/custom/', import.meta.url)
const read = url => readFileSync(url, 'utf8').replaceAll('\r\n','\n')
const validator = read(new URL('pack.js', web))
writeFileSync(new URL('scripts/pack.cjs', dir), validator)
writeFileSync(new URL('official.json', web), JSON.stringify(official, null, 2) + '\n')
writeFileSync(new URL('assets/official-light.dshskin.json', dir), JSON.stringify(official.light.skin, null, 2) + '\n')
const masks = {}
for (const name of ['contour', 'tide', 'route', 'score', 'swell', 'skyline', 'soundwave']) {
  masks[name] = Buffer.from(read(new URL('../tablet/' + name + '.svg', web))).toString('base64')
}
writeFileSync(new URL('assets/motifs.json', dir), JSON.stringify(masks, null, 2) + '\n')
const names = ['SKILL.md', 'agents/openai.yaml', 'assets/tide.dshskin.json', 'assets/harbor.dshskin.json', 'assets/official-light.dshskin.json', 'assets/motifs.json', 'scripts/pack.cjs', 'scripts/skin.cjs']
const files = names.map(name => ({
  name: 'dsh-remote-skin/' + name, data: Buffer.from(read(new URL(name, dir)))
}))
const prompt = files[0].data.toString().replace(/^---\n[\s\S]*?\n---\n/, '').trim()
if (!prompt || prompt.startsWith('---')) throw new Error('Missing skin skill instructions')
const zip = buildZip(files).toString('base64')
const output = JSON.stringify({prompt, zip}) + '\n'
if (Buffer.byteLength(output) > 128 * 1024) throw new Error('Skin skill exceeds Android asset limit')
writeFileSync(new URL('skill.json', web), output)
