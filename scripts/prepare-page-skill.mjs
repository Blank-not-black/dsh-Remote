// Only ship reviewed authoring resources, never a workspace or user profile.
import { readFileSync, writeFileSync } from 'node:fs'
import { buildZip, packDshui, readDshui, packDistribution, pageOrder } from '../packages/plugin/dshui-archive.mjs'
import { validateDshuiDefinition } from '../packages/plugin/remote-ui-protocol.mjs'

const root = new URL('../',import.meta.url)
const read = name => readFileSync(new URL(name,root),'utf8').replaceAll('\r\n','\n')
const refs = 'packages/plugin/skills/dsh-remote-extension-dev/references/'
const skill = read(refs + 'page-package.md')
const prompt = skill.replace(/^---\n[\s\S]*?\n---\n/,'').trim()
if (!prompt || prompt.startsWith('---')) throw new Error('Missing page instructions')
const files = []
function add(name, text = read(name)) {
  files.push({name:'dsh-remote-page/'+name, data:Buffer.from(text)})
}
add('SKILL.md',skill)
add('references/protocol-v1.md',read(refs + 'protocol-v1.md'))
add('scripts/dshui.mjs')
for (const name of ['dshui-archive','remote-ui-protocol','remote-extension-dev']) add('packages/plugin/'+name+'.mjs')
add('public/remote-extensions.js')
add('public/remote-extensions.css')
add('public/package.json','{"type":"commonjs"}\n')
const skin = 'packages/plugin/skills/dsh-remote-skin/'
for (const file of ['scripts/pack.cjs','scripts/skin.cjs','assets/harbor.dshskin.json','assets/motifs.json','assets/tide.dshskin.json'])
  add(skin+file)
let example, studio
for (const id of ['system','trends','feed','studio']) {
  const base = 'examples/dshui/'+id+'/'
  const manifest = read(base+'manifest.json'), page = read(base+'pages/main.json')
  const raw = JSON.parse(manifest)
  const pages = Object.fromEntries(pageOrder(raw).slice(1).map(key=>[key,JSON.parse(read(base+'pages/'+key+'.json'))]))
  const bytes = packDshui({manifest:raw,page:JSON.parse(page),pages})
  validateDshuiDefinition(readDshui(bytes))
  if (id === 'system') example = bytes.toString('base64')
  if (id === 'studio') studio = packDistribution(bytes,read(skin+'assets/harbor.dshskin.json')).toString('base64')
  add(base+'manifest.json',manifest)
  add(base+'pages/main.json',page)
  for (const key of Object.keys(pages)) add(base+'pages/'+key+'.json')
}
const zip = buildZip(files).toString('base64')
const output = JSON.stringify({prompt,zip,example,studio})+'\n'
if (Buffer.byteLength(output) > 192 * 1024) throw new Error('Page skill exceeds Android asset limit')
writeFileSync(new URL('public/page-skill.json',root),output)
