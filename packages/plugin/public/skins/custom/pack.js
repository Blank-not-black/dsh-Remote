/* Versioned data contract shared by the browser and the bundled skin skill.
 * CSS properties, selectors and resource URLs are never supplied by a package. */
'use strict'
;(function () {
  const MAX_BYTES = 2 * 1024 * 1024
  const legacySlots = ['wallpaper', 'portrait', 'avatar', 'chat', 'files', 'devices', 'more',
    'commands', 'attachment', 'send', 'back', 'host', 'relay', 'pages', 'plugins',
    'schedule', 'receipts', 'general', 'model', 'notify', 'about']
  const tabletSlots = ['landscape', 'hero', 'badge', 'idle']
  const slots = [...legacySlots, ...tabletSlots]
  const motifs = ['contour','tide','score','route','none']
  const pageWalls = ['homeWall','chatWall','filesWall','devicesWall','moreWall']
  const states = ['thinking','working','done','error']
  const nav = ['chat','files','devices','more']
  const v3Slots = [...pageWalls, ...states, ...nav.map(key => key+'Active')]
  const allSlots = [...slots, ...v3Slots]
  const parts = ['user','assistant','composer','card','nav','button']
  const shadows = { none:'none', soft:'0 2px 8px #1127490d', raised:'0 5px 16px #1127491c' }
  const isWall = slot => slot === 'wallpaper' || slot === 'landscape' || pageWalls.includes(slot)
  const isArt = slot => slot === 'portrait' || slot === 'hero'
  const maxEdge = slot => isWall(slot) ? 2560 : isArt(slot) ? 2048 : 512
  const colors = ['background', 'panel', 'text', 'muted', 'accent', 'onAccent']
  const prefix = 'data:image/png;base64,'
  const jpegPrefix = 'data:image/jpeg;base64,'
  const wallDefaults = { fit:'cover', opacity:32, x:50, y:50, tileSize:128 }
  function wallStyle(options) {
    const {fit, opacity, x, y, tileSize} = { ...wallDefaults, ...options }
    return { position:x+'% '+y+'%', size:fit === 'tile' ? tileSize+'px auto' : fit,
      repeat:fit === 'tile' ? 'repeat' : 'no-repeat', opacity:opacity / 100 }
  }
  function check(ok, field) {
    if (!ok) throw new Error(field)
  }
  function fields(value, allowed, field) {
    check(value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).every(key => allowed.includes(key)), field)
  }
  function luminance(hex) {
    const c = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255)
      .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
    return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]
  }
  function contrast(a, b) {
    const x = luminance(a), y = luminance(b)
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05)
  }
  // A camera photo can remain JPEG. Require a bounded baseline or progressive
  // frame before the first scan. The picker also decodes the actual image.
  function jpeg(bytes, key) {
    const word = i => bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1)
    check(word(0) === 0xffd8 && word(bytes.length - 2) === 0xffd9, key)
    let frame = false
    for (let i = 2; i + 4 < bytes.length;) {
      check(bytes.charCodeAt(i++) === 255, key)
      while (bytes.charCodeAt(i) === 255) i++
      const marker = bytes.charCodeAt(i++), length = word(i)
      check(length >= 2 && i + length <= bytes.length - 2, key)
      if (marker === 0xda) {
        check(frame && length >= 8 && i + length < bytes.length - 2, key)
        return
      }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker)) {
        check(!frame && [0xc0,0xc2].includes(marker) && length >= 11, key)
        for (const n of [word(i+3), word(i+5)]) check(n > 0 && n <= 2560, key + ' size')
        frame = true
      }
      i += length
    }
    throw new Error(key)
  }
  function imageData(value, slot) {
    const key = 'images.' + slot
    check(typeof value === 'string', key)
    const photo = isWall(slot) && value.startsWith(jpegPrefix)
    check(photo || value.startsWith(prefix), key)
    const base64 = value.slice(photo ? jpegPrefix.length : prefix.length)
    check(/^[A-Za-z0-9+/]+={0,2}$/.test(base64), key)
    let bytes
    try { bytes = atob(base64) } catch { throw new Error(key) }
    check(btoa(bytes) === base64, key)
    if (photo) return jpeg(bytes, key)
    check(bytes.startsWith('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'), key)
    const uint = i => (bytes.charCodeAt(i) * 0x1000000 + (bytes.charCodeAt(i+1) << 16) +
      (bytes.charCodeAt(i+2) << 8) + bytes.charCodeAt(i+3))
    const width = uint(16), height = uint(20), max = maxEdge(slot)
    check(width > 0 && width <= max && height > 0 && height <= max, key + ' size')
    let data = false
    for (let i = 8; i + 12 <= bytes.length;) {
      const length = uint(i), type = bytes.slice(i + 4, i + 8)
      check(!['acTL', 'fcTL', 'fdAT'].includes(type), key)
      i += 12 + length
      if (type === 'IDAT' && length) data = true
      if (type === 'IEND') {
        check(data && !length && i === bytes.length, key)
        return
      }
    }
    throw new Error(key)
  }
  function bounded(obj, key, min, max, label) {
    if (key in obj) check(Number.isInteger(obj[key]) && obj[key] >= min && obj[key] <= max, label+'.'+key)
  }
  const hex = v => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
  function validatePalette({colors:c, components}, mode, path) {
    fields(c, colors, path+'colors')
    for (const key of colors) check(hex(c[key]), path+'colors.' + key)
    for (const bg of ['background', 'panel']) {
      check(mode === 'light' ? luminance(c[bg]) >= .75 : luminance(c[bg]) <= .06, path+'mode/' + bg)
      for (const fg of ['text','muted','accent']) check(contrast(c[bg], c[fg]) >= 4.5, path+fg + '/' + bg + ' < 4.5')
    }
    check(contrast(c.accent, c.onAccent) >= 4.5, path+'onAccent/accent < 4.5')
    if (components === undefined) return
    fields(components, parts, path+'components')
    for (const [part, partStyle] of Object.entries(components)) {
      const label = path+'components.'+part
      fields(partStyle, ['fill','line','radius','shadow'], label)
      bounded(partStyle, 'radius', 0, 28, label)
      if ('shadow' in partStyle) check(typeof partStyle.shadow === 'string' && Object.hasOwn(shadows, partStyle.shadow), label+'.shadow')
      for (const key of ['fill','line']) if (key in partStyle) check(hex(partStyle[key]), label+'.'+key)
      if (partStyle.fill) {
        for (const fg of part === 'button' ? ['onAccent'] : ['text','muted','accent'])
          check(contrast(partStyle.fill, c[fg]) >= 4.5, label+'.fill/'+fg+' < 4.5')
      }
    }
  }
  const opposite = mode => mode === 'light' ? 'dark' : 'light'
  function variant(skin, mode) {
    if (!skin.alternate || mode !== opposite(skin.mode)) return skin
    return { ...skin, mode, colors:skin.alternate.colors, components:skin.alternate.components }
  }
  function parse(text) {
    check(typeof text === 'string' && text.length <= MAX_BYTES &&
      new TextEncoder().encode(text).length <= MAX_BYTES, '2 MiB')
    let skin
    try { skin = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw new Error('JSON') }
    const allowed = ['schema','version','id','name','revision','mode','colors','radius','pattern','images','wallpaper']
    if ([2,3].includes(skin?.version)) allowed.push('motif','landscapeLayout')
    if (skin?.version === 3) allowed.push('components','character','typography','alternate')
    fields(skin, allowed, 'manifest')
    check(skin.schema === 'dsh-skin' && [1,2,3].includes(skin.version), 'schema/version')
    if ('motif' in skin) check(motifs.includes(skin.motif), 'motif')
    check(typeof skin.id === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(skin.id), 'id')
    check(typeof skin.name === 'string' && skin.name.length <= 40 && skin.name.trim() &&
      !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069<>]/.test(skin.name), 'name')
    check(Number.isSafeInteger(skin.revision) && skin.revision > 0, 'revision')
    check(['light','dark'].includes(skin.mode), 'mode')
    if ('radius' in skin) check(Number.isInteger(skin.radius) && skin.radius >= 0 && skin.radius <= 24, 'radius')
    if ('pattern' in skin) check(['none','grid','dots'].includes(skin.pattern), 'pattern')
    validatePalette(skin, skin.mode, '')
    if ('alternate' in skin) {
      fields(skin.alternate, ['colors','components'], 'alternate')
      validatePalette(skin.alternate, opposite(skin.mode), 'alternate.')
    }
    if ('character' in skin) {
      const c = skin.character
      fields(c, ['x','y','width','opacity','motion'], 'character')
      for (const k of ['x','y']) bounded(c,k,0,100,'character')
      bounded(c,'width',20,80,'character')
      bounded(c,'opacity',0,40,'character')
      if ('motion' in c) check(['none','float','breathe'].includes(c.motion), 'character.motion')
    }
    if ('typography' in skin) {
      const t = skin.typography
      fields(t, ['scale','lineHeight','density'], 'typography')
      bounded(t,'scale',90,115,'typography')
      bounded(t,'lineHeight',140,190,'typography')
      if ('density' in t) check(['compact','normal','relaxed'].includes(t.density), 'typography.density')
    }
    if ('images' in skin) {
      fields(skin.images, skin.version === 1 ? legacySlots : skin.version === 2 ? slots : allSlots, 'images')
      for (const [slot, image] of Object.entries(skin.images)) imageData(image, slot)
      for (const key of nav) if (skin.images[key+'Active']) check(skin.images[key], 'images.'+key)
    }
    for (const prop of ['wallpaper','landscapeLayout']) {
      if (!(prop in skin)) continue
      fields(skin[prop], Object.keys(wallDefaults), prop)
      const {fit, opacity, x, y, tileSize} = { ...wallDefaults, ...skin[prop] }
      check(['cover','contain','tile'].includes(fit), prop+'.fit')
      for (const [key, value] of Object.entries({opacity, x, y}))
        check(Number.isInteger(value) && value >= 0 && value <= 100, prop+'.' + key)
      check(Number.isInteger(tileSize) && tileSize >= 32 && tileSize <= 512, prop+'.tileSize')
    }
    return skin
  }
  const api = { MAX_BYTES, slots, tabletSlots, motifs, isWall, isArt, maxEdge, prefix, jpegPrefix, parse, wallStyle, wallDefaults,
    allSlots, v3Slots, pageWalls, states, parts, shadows, variant }
  if (typeof module === 'object' && module.exports) module.exports = api
  else window.DshSkinPack = api
})()
