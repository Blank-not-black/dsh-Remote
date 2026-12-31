import { readFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const pages = ['index.html', 'desktop/desktop.html', 'admin.html', 'plugin.html']
const metadata = ['version.json', 'build.json', 'update.json', 'skins/custom/skill.json', 'skins/custom/official.json', 'page-skill.json']

export async function verifyWebAssets(source, destination) {
  const queue = [...pages, ...metadata]
  const checked = new Set()
  for (const relative of queue) {
    if (checked.has(relative)) continue
    checked.add(relative)
    const bytes = await readFile(resolve(source, relative))
    const copied = await readFile(resolve(destination, relative))
    if (!bytes.equals(copied)) throw new Error('Web asset differs after sync: ' + relative)
    if (!relative.endsWith('.html')) continue
    // Resolve the management page's URLs as the gateway serves them.
    const base = new URL(relative === 'admin.html' ? 'admin/ui' : relative, 'https://assets.invalid/')
    for (const match of bytes.toString().matchAll(/\b(?:src|href)=(['"])([^'"<>]+)\1/g)) {
      const value = match[2]
      if (/^(?:[a-z]+:|\/\/|#)/i.test(value)) continue
      const url = new URL(value, base)
      const file = decodeURIComponent(url.pathname.slice(1))
      if (!/\.(?:js|css|html|json|webmanifest|png|svg|ico|webp|jpg|woff2)$/i.test(file)) continue
      if (!resolve(source, file).startsWith(resolve(source) + sep)) throw new Error('Invalid Web asset: ' + file)
      queue.push(file)
    }
  }
  return checked.size
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const count = await verifyWebAssets(resolve(root, 'public'), resolve(root, process.argv[2]))
  console.log('Verified ' + count + ' Web assets after sync.')
}
