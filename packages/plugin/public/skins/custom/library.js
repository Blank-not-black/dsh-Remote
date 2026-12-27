/* Local skin library. The store name and keys deliberately do not depend on
 * the plugin version, connected server, resource cache or build ID. */
'use strict'
;(function () {
  const { parse, MAX_BYTES } = window.DshSkinPack
  const SNAPSHOT = 'dshSkinFirst'
  const LIMIT = 12
  const key = skin => 'custom:' + skin.id
  const here = window.location
  const profile = !!here && /^https?:$/.test(here.protocol) &&
    ['localhost','127.0.0.1','[::1]'].includes(here.hostname) && here.pathname.startsWith('/remote/')

  async function owner(action, values = {}) {
    const response = await fetch('/remote/admin/api/skin-packages', {
      method:'POST', credentials:'same-origin', redirect:'error', cache:'no-store',
      headers:{'content-type':'application/json','x-dsh-remote-client':'admin'},
      body:JSON.stringify({action, ...values}), signal:AbortSignal.timeout(15000)
    })
    if (response.status === 409) throw new Error('changed')
    if (response.status === 413) throw new Error('limit')
    if (!response.ok) throw new Error('storage')
    const data = await response.json()
    if (!data.ok) throw new Error('storage')
    return data
  }

  function transaction(write, run) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('dsh-remote-skins', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('skins')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        let result, failure
        try {
          const tx = db.transaction('skins', write ? 'readwrite' : 'readonly')
          tx.onabort = () => reject(failure || tx.error)
          tx.oncomplete = () => resolve(result)
          const store = tx.objectStore('skins')
          run(store, (query, callback) => {
            query.onsuccess = () => {
              try { result = callback(query.result) }
              catch (error) { failure = error; tx.abort() }
            }
          })
        } catch (error) { reject(error) }
        finally { db.close() }
      }
    })
  }

  function decode(id, text) {
    const skin = parse(text)
    if (key(skin) !== id) throw new Error('id')
    return skin
  }
  const read = id => transaction(false, (store, after) =>
    after(store.get(id), row => row && decode(id, row.current)))
  async function list() {
    const result = profile ? await owner('list') :
      await transaction(false, (store, after) => after(store.getAll(), rows => ({ rows })))
    return { revision:result.revision, rows:result.rows.map(row => {
      try { return { ...row, skin: decode(row.id, row.current) } }
      catch { return { ...row, invalid: true } }
    }) }
  }
  // A local settings reset never deletes a host profile's shared library.
  const clear = () => profile ? true : transaction(true, (store, after) => after(store.clear(), () => true))
  async function restore(id) {
    if (!profile) return read(id)
    const { current } = await owner('current')
    return current && parse(current)
  }
  async function deselect() {
    if (profile && active) await owner('deselect', { id:key(active) })
  }

  // Compare and replace inside one IDB transaction. Never commit the selection
  // or discard the last working revision until the write has succeeded.
  async function change(id, expected, action, text, revision) {
    if (profile) {
      const result = await owner(action, { id, text, revision })
      return result.current && decode(id, result.current)
    }
    if (action === 'select') {
      const skin = await read(id)
      if (!skin || JSON.stringify(skin) !== expected) throw new Error('changed')
      return skin
    }
    return transaction(true, (store, after) => after(store.get(id), old => {
      if (old?.current !== expected) throw new Error('changed')
      if (action === 'remove' && old) return store.delete(id)
      if (action === 'rollback' && old?.previous) text = old.previous
      else if (action !== 'install') throw new Error('changed')
      const skin = decode(id, text)
      if (old?.current === text) return skin
      let previous
      try { if (old && decode(id, old.current)) previous = old.current } catch {}
      const put = () => { store.put({ id, current: text, previous }, id); return skin }
      if (old) return put()
      after(store.count(), count => {
        if (count >= LIMIT) throw new Error('limit')
        return put()
      })
    }))
  }

  async function inspect(file) {
    if (file.size > MAX_BYTES) throw new Error('2 MiB')
    const skin = parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
    for (const [slot, src] of Object.entries(skin.images || {})) {
      const img = new Image()
      img.src = src
      try { await img.decode() } catch { throw new Error('images.' + slot) }
    }
    const text = JSON.stringify(skin)
    parse(text)
    return { id: key(skin), skin, text }
  }

  // Only the bundled catalogue can refer to bundled PNGs. Export fully
  // embedded, portable data through the same encoder and parser as user images.
  async function official(id, base) {
    const get = async path => {
      const url = new URL('skins/' + path, base)
      url.search = new URL(base).search
      const response = await fetch(url, { mode:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000) })
      if (!response.ok) throw new Error('example')
      return response
    }
    const catalog = await (await get('custom/official.json')).json()
    if (!Object.hasOwn(catalog, id)) throw new Error('example')
    const { skin, files } = catalog[id]
    parse(JSON.stringify(skin))
    const images = {}
    for (const [slot, path] of Object.entries(files)) {
      if (!window.DshSkinPack.slots.includes(slot) || !/^[a-z0-9-]+\/[a-z0-9-]+\.png$/.test(path)) throw new Error('example')
      images[slot] = await artwork(await (await get(path)).blob(), slot)
    }
    return parse(JSON.stringify({ ...skin, images }))
  }

  // User-selected files never become file paths in a package. Rasterize just
  // one frame locally, drop metadata and leave room for additional icons.
  async function artwork(file, slot) {
    if (!file.size || file.size > 16 * 1024 * 1024) throw new Error('16 MiB')
    const head = String.fromCharCode(...new Uint8Array(await file.slice(0,12).arrayBuffer()))
    if (!head.startsWith('\x89PNG\r\n\x1a\n') && !head.startsWith('\xff\xd8\xff') &&
        !(head.startsWith('RIFF') && head.slice(8) === 'WEBP')) throw new Error('PNG / JPEG / WebP')
    const bitmap = await createImageBitmap(file)
    try {
      const canvas = document.createElement('canvas')
      const wall = window.DshSkinPack.isWall(slot), portrait = window.DshSkinPack.isArt(slot)
      const max = wall ? 1920 : portrait ? 1440 : 128
      const limit = wall ? 990000 : portrait ? 700000 : 32000
      const ctx = canvas.getContext('2d')
      for (let scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height)); ; scale *= .8) {
        canvas.width = Math.max(1, Math.round(bitmap.width * scale))
        canvas.height = Math.max(1, Math.round(bitmap.height * scale))
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        let data = canvas.toDataURL('image/png')
        if (wall && data.length > limit) {
          // Keep transparency for tiled patterns. Prefer JPEG for opaque photos.
          const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
          let opaque = true
          for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break }
          if (opaque) data = canvas.toDataURL('image/jpeg', .84)
        }
        if (data.length <= limit && data.startsWith('data:image/')) return data
        if (Math.max(canvas.width, canvas.height) <= 32) throw new Error('image')
      }
    } finally { bitmap.close() }
  }

  async function exportResult(started) {
    if (!started) throw new Error('export')
    for (let n = 0; n < 600; n++) {
      await new Promise(resolve => setTimeout(resolve, 400))
      const state = window.NativeFile.getSkinExportStatus()
      if (state === 'saved' || state === 'cancelled') return state
      if (state !== 'picking') break
    }
    throw new Error('export')
  }
  function download(filename, data, type) {
    const link = document.createElement('a')
    link.download = filename
    link.href = URL.createObjectURL(new Blob([data], { type }))
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    return 'download'
  }
  async function save(skin) {
    const text = JSON.stringify(skin)
    if (window.NativeFile?.exportSkin) return exportResult(window.NativeFile.exportSkin(text))
    return download(skin.id + '.dshskin.json', text, 'application/json')
  }
  async function saveSkill(zip) {
    if (window.NativeFile?.exportSkinSkill) return exportResult(window.NativeFile.exportSkinSkill())
    if (window.NativeFile || window.Capacitor?.isNativePlatform?.()) throw new Error('unsupported')
    const data = atob(zip)
    if (!data.startsWith('PK\x03\x04')) throw new Error('export')
    return download('dsh-remote-skin.zip', Uint8Array.from(data, c => c.charCodeAt(0)), 'application/zip')
  }

  const root = document.documentElement
  let active
  const properties = new Set()
  function paint(skin) {
    active = skin
    for (const prop of properties) root.style.removeProperty(prop)
    properties.clear()
    if (!skin) {
      root.removeAttribute('data-custom-skin')
      root.removeAttribute('data-skin-images')
      root.removeAttribute('data-skin-motif')
      return
    }
    root.setAttribute('data-theme', skin.mode === 'light' ? 'light' : 'default')
    root.setAttribute('data-custom-skin', skin.pattern || 'none')
    root.setAttribute('data-skin-motif', skin.motif || 'contour')
    const images = skin.images || {}
    root.setAttribute('data-skin-images', Object.keys(images).join(' '))
    const {background:bg, panel, text, muted, accent, onAccent} = skin.colors
    const palette = {
      bg, 'bg-2':bg, panel, 'panel-2':panel, text, muted, accent, 'on-accent':onAccent,
      'accent-strong':accent, 'accent-soft':accent+'18', 'accent-line':accent+'66',
      'accent-2':accent, 'accent-2-strong':accent, 'accent-2-soft':accent+'18', 'accent-2-line':accent+'66',
      'brand-a':accent, 'brand-b':accent, line:text+'36', divider:text+'24',
      'nav-bg':panel+'FA', 'nav-active':accent, 'nav-muted':muted, 'head-bg':bg+'FA',
      'composer-bg':panel+'FA', 'text-disabled':text+'88', glow:accent+'50',
      'head-running-bg':panel, 'head-running-line':accent, radius:(skin.radius ?? 14)+'px'
    }
    for (const [slot, src] of Object.entries(images)) {
      palette['skin-' + slot] = 'url("' + src + '")'
      palette['original-' + slot] = 'hidden'
    }
    if (images.wallpaper || images.landscape) {
      for (const [key, value] of Object.entries(window.DshSkinPack.wallStyle(skin.wallpaper)))
        palette['wall-' + key] = String(value)
    }
    if (images.landscape) {
      for (const [key, value] of Object.entries(window.DshSkinPack.wallStyle(skin.landscapeLayout || skin.wallpaper)))
        palette['landscape-' + key] = String(value)
    }
    for (const [name, value] of Object.entries(palette)) {
      const prop = '--dsr-' + name
      properties.add(prop)
      root.style.setProperty(prop, value)
    }
  }

  // Small, validated palette only. Artwork stays in the chosen library.
  function remember(skin) {
    try {
      if (!skin) return localStorage.removeItem(SNAPSHOT)
      const { images, ...palette } = skin
      const text = JSON.stringify(palette)
      if (localStorage.getItem(SNAPSHOT) !== text) localStorage.setItem(SNAPSHOT, text)
    } catch {}
  }
  try {
    const id = localStorage.getItem('dshTheme')
    if (id?.startsWith('custom:')) {
      const first = localStorage.getItem(SNAPSHOT)
      if (first && first.length < 2048) {
        const skin = decode(id, first)
        if (!skin.images) paint(skin)
      }
    }
  } catch {}

  window.DshSkinLibrary = { key, profile, list, read, restore, deselect, inspect, artwork, official, change, clear, save, saveSkill, paint, remember,
    get active() { return active } }
})()
