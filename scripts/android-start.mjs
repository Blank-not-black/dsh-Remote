import { readFileSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { pageAssetGroups, combinePageGroup } from '../lib/page-assets.cjs'

// Keep the verified public/ tree intact, including index.html for tablet panes.
// Only the generated Capacitor configuration selects the optimized entry.
const entry = '/android-start.html'
export function androidStartFiles(dir) {
  const read = file => readFileSync(join(dir, file), 'utf8')
  const { buildId } = JSON.parse(read('build.json'))
  let html = read('index.html')
  if (!/^[a-f0-9]{64}$/.test(buildId) || !html.includes('<meta name="dsh-remote-build" content="' + buildId + '">')) {
    throw Error('Android entry does not match build.json')
  }
  const output = new Map()
  for (const [id, group] of pageAssetGroups(buildId)) {
    const { pattern, replacement } = group.patterns[0]
    if (!pattern.test(html)) continue
    // A real file next to the first asset preserves relative style URLs.
    // Capacitor serves local paths and cannot route gateway query variants.
    const target = posix.join(posix.dirname(group.files[0]), 'dsr-android-' + id + '.' + group.ext)
    output.set(target, combinePageGroup(group, group.files.map(read)))
    const tag = replacement.replace(group.files[0], target).replace('&amp;dsr-pack=' + id, '')
    html = html.replace(pattern, tag)
  }
  if (!output.size) throw Error('No matching Android startup assets')
  // Icons have inline SVG fallbacks and their module handles both early and
  // late initialization. Its import tree need not hold up DOMContentLoaded.
  const icons = '<script type="module" src="morphicons-init.js?dsr-build=' + buildId + '"'
  html = html.replace(icons + '>', icons + ' async>')
  output.set(entry.slice(1), html)
  return output
}

export function prepareAndroidStart(assets) {
  const configFile = join(assets, 'capacitor.config.json')
  const config = JSON.parse(readFileSync(configFile, 'utf8'))
  if (config.server?.url || (config.server?.appStartPath && config.server.appStartPath !== entry)) {
    throw Error('Cannot override an existing Capacitor start page')
  }
  const dir = join(assets, 'public')
  const files = androidStartFiles(dir)
  for (const [name, content] of files) writeFileSync(join(dir, name), content)
  for (const [name, content] of files) {
    if (readFileSync(join(dir, name), 'utf8') !== content) throw Error('Android startup mismatch: ' + name)
  }
  config.server = { ...config.server, appStartPath: entry }
  writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n')
  console.log('Prepared Android startup entry with ' + (files.size - 1) + ' local asset groups.')
}
