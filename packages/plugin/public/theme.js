/* DSH Remote 皮肤系统 · 零依赖
 * 皮肤通过 html[data-theme] 应用。
 * 优先级: localStorage dshTheme > 蓝色大肥鱼（默认）
 * set() 写入用户显式选择; applyCurrent() 只应用，不覆盖已有选择。 */
'use strict'
;(function () {
  const KEY = 'dshTheme'
  const library = window.DshSkinLibrary
  const DEFAULT = 'fish'
  const VALID = ['default', 'dark', 'light', 'neutral', 'mono', 'fish', 'penguin', 'penguin-night', 'bocchi', 'nijika', 'ryo', 'kita', 'penguin-logistics', 'miku']
  const mq = window.matchMedia('(prefers-color-scheme: light)')
  const store = {
    get(k) { try { return localStorage.getItem(k) } catch { return null } },
    set(k, v) { try { localStorage.setItem(k, v); return true } catch { return false } }
  }

  function system() {
    return mq.matches ? 'light' : 'default'
  }

  function get() {
    const saved = store.get(KEY)
    if (library?.active) return library.key(library.active)
    return VALID.includes(saved) ? saved : DEFAULT
  }

  function syncMeta() {
    // The selected theme is already on the root. Avoid a synchronous style
    // calculation while the WebView is still parsing the page.
    if (document.readyState === 'loading' && window.Capacitor?.isNativePlatform?.()) {
      requestAnimationFrame(() => setTimeout(updateMeta, 0))
      return
    }
    updateMeta()
  }
  function updateMeta() {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--dsr-bg').trim()
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta && bg) meta.setAttribute('content', bg)
  }

  function announce(t) {
    window.dispatchEvent(new CustomEvent('dsh-theme-change', { detail: { theme: t } }))
    if (window.parent !== window) {
      window.parent.postMessage({ source: 'dsh-remote-theme', type: 'change', theme: t }, location.origin)
    }
  }

  function applyAttr(t, skin) {
    library?.paint(skin)
    if (!skin) document.documentElement.setAttribute('data-theme', t)
    syncMeta()
    announce(t)
  }

  let generation = 0
  function applyCurrent() {
    const run = ++generation
    const id = store.get(KEY)
    if (library && (library.profile || id?.startsWith('custom:'))) {
      if (library.active && library.key(library.active) === id) syncMeta()
      else applyAttr(VALID.includes(id) ? id : DEFAULT)
      library.restore(id).then(skin => {
        if (run !== generation || store.get(KEY) !== id) return
        if (!skin) return applyAttr(VALID.includes(id) ? id : DEFAULT)
        const restored = library.key(skin)
        if (library.profile && restored !== id) store.set(KEY, restored)
        library.remember(skin)
        applyAttr(restored, skin)
      }).catch(() => { if (run === generation) applyAttr(VALID.includes(id) ? id : DEFAULT) })
    } else applyAttr(get())
    return get()
  }

  function set(t, skin) {
    if (!VALID.includes(t) && !(skin && library?.key(skin) === t)) return get()
    if (!store.set(KEY, t) && skin && !library.profile) throw new Error('storage')
    ++generation
    library?.remember(skin)
    applyAttr(t, skin)
    return t
  }

  function currentSkin() { return library?.active }
  mq.addEventListener?.('change', () => {
    if (library?.active?.alternate) applyAttr(library.key(library.active), library.active)
  })
  if (library) window.addEventListener('storage', event => {
    if (!event.key || event.key === KEY || event.key === 'dshSkinFirst') applyCurrent()
  })

  // One picker for mobile, admin and desktop. Assets resolve beside theme.js,
  // including when the admin page is served under /remote/.
  const assetBase = document.currentScript?.src
  const GROUPS = [
    { id: 'basic', zh: '基础配色', en: 'Essentials', themes: ['default', 'dark', 'light', 'neutral', 'mono'] },
    { id: 'fish', zh: '蓝色大肥鱼', en: 'Blue Fat Fish', themes: ['fish'] },
    { id: 'arknights', zh: '明日方舟', en: 'Arknights', themes: ['penguin-logistics'] },
    { id: 'endfield', zh: '明日方舟：终末地', en: 'Arknights: Endfield', themes: ['penguin', 'penguin-night'] },
    { id: 'bocchi', zh: '孤独摇滚！', en: 'BOCCHI THE ROCK!', themes: ['bocchi', 'nijika', 'ryo', 'kita'] },
    { id: 'miku', zh: '初音未来', en: 'Hatsune Miku', themes: ['miku'] }
  ]
  const ART = {
    'penguin-logistics': 'penguin-logistics/standing.png',
    fish: 'blue-fish/mascot.png', penguin: 'penguin/mascot.png', 'penguin-night': 'penguin/mascot.png',
    bocchi: 'bocchi/stand.png', nijika: 'nijika/stand.png', ryo: 'ryo/stand.png', kita: 'kita/stand.png', miku: 'miku/chibi.png'
  }
  const DARK = new Set(['default', 'dark', 'mono', 'penguin-night', 'penguin-logistics'])
  let picker = null

  let serial = 0
  function authorNode(tag, cls, text) {
    const el = document.createElement(tag)
    if (cls) el.className = cls
    if (text) el.textContent = text
    return el
  }
  function authoringTools(tr, kind, inspectExample) {
    const page = kind === 'page'
    const box = authorNode('div','dsr-skin-agent')
    if (page) box.classList.add('dsr-page-guide')
    const toggle = authorNode('button','dsr-agent-toggle',page ? tr('制作与导入页面包','Create and import pages') : tr('用 Codex 或其他 AI 设计', 'Design with Codex or another AI'))
    toggle.type = 'button'
    const panel = authorNode('div')
    panel.id = 'dsr-'+kind+'-agent-'+(++serial)
    panel.hidden = true
    toggle.setAttribute('aria-controls',panel.id)
    toggle.setAttribute('aria-expanded','false')
    const help = authorNode('ol','dsr-author-steps')
    const steps = page ? [
      tr('让 AI 制作 .dshui，或下载 Skill 包，解压后按 SKILL.md 修改示例。','Ask AI for a .dshui, or unzip the skill and follow SKILL.md to edit a sample.'),
      tr('在电脑本机管理页点「管理页面包」，选择 .dshui 或带皮肤的 .dshpack，核对后导入。','In Manage packages, review and import a .dshui or a .dshpack with a skin.'),
      tr('在「扩展授权」允许目标设备访问该版本。连接同一电脑，刷新列表后打开。可在页签间切换，配套皮肤需单独确认。','Grant access to the device. Connect to that host and refresh the list. Switch tabs and optionally preview and apply the skin.')
    ] : [
      tr('把说明和风格要求发给 AI，或解压 Skill 包，按 SKILL.md 生成配色、图片和预览。','Send AI the instructions and your design brief, or unzip the skill and follow SKILL.md to create a preview.'),
      tr('点「导入皮肤」选择 .dshskin.json，核对预览后应用。Skill 压缩包仅用于制作。','Import the .dshskin.json here. Review and apply it. The skill ZIP is for authoring only.'),
      tr('同 ID 更新保留上一版，可回滚。切换到内置皮肤即可停用。','Updates with the same ID keep one backup. Roll back or select a built-in skin to stop using it.')
    ]
    for (const line of steps) help.append(authorNode('li','',line))
    const buttons = authorNode('div','dsr-skin-actions')
    const copy = authorNode('button','dsr-skin-button',tr('复制给 AI','Copy for AI'))
    const save = authorNode('button','dsr-skin-button',tr('下载 Skill 包','Download skill'))
    copy.type = save.type = 'button'
    const result = authorNode('div','dsr-agent-status')
    result.setAttribute('role','status')
    const manual = authorNode('textarea')
    manual.readOnly = true
    manual.hidden = true
    manual.setAttribute('aria-label',page ? tr('页面包制作说明','Page instructions') : tr('皮肤制作说明','Skin instructions'))
    let data, loading = false
    // Fetch only public authoring instructions. Never include the selected
    // skin, a host URL, credentials or any profile fields in copied text.
    toggle.onclick = async () => {
      panel.hidden = !panel.hidden
      toggle.setAttribute('aria-expanded', String(!panel.hidden))
      if (panel.hidden || data || loading) return
      loading = true
      for (const button of buttons.children) button.disabled = true
      result.textContent = tr('正在读取说明…','Loading instructions…')
      try {
        const url = new URL(page ? 'page-skill.json' : 'skins/custom/skill.json',assetBase || document.baseURI)
        const response = await fetch(url, {cache:'no-store', redirect:'error', mode:'same-origin', signal:AbortSignal.timeout(12000)})
        if (!response.ok) throw new Error()
        const bundle = await response.json()
        if (typeof bundle?.prompt !== 'string' || !bundle.prompt || typeof bundle.zip !== 'string' || !bundle.zip.startsWith('UEsDB')) throw new Error()
        data = bundle
        for (const button of buttons.children) button.disabled = false
        result.textContent = ''
      } catch {
        result.textContent = tr('读取失败，收起后重新展开可重试。','Could not load. Close and reopen to retry.')
      } finally { loading = false }
    }
    copy.onclick = async () => {
      manual.hidden = true
      const text = (page ? tr('请按以下说明帮我制作 DSH Remote 页面包。','Build a DSH Remote page package following these instructions. Reply in English.') : tr('请按照以下说明帮我设计 DSH Remote 皮肤。','Help me design a DSH Remote skin using these instructions. Reply in English.')) + '\n\n' + data.prompt
      try { await navigator.clipboard.writeText(text) }
      catch {
        // A modal makes temporary elements outside it inert. Keep the
        // manual selection inside the dialog, including on LAN HTTP.
        manual.value = text
        manual.hidden = false
        manual.focus()
        manual.select()
        let copied = false
        try { copied = document.execCommand('copy') } catch {}
        if (!copied) {
          result.textContent = tr('已选中说明，请手动复制。','Instructions selected. Copy them manually.')
          return
        }
        manual.hidden = true
        copy.focus()
      }
      result.textContent = tr('已复制制作说明，不含你的图片和配置。','Copied instructions without personal images or settings.')
    }
    save.onclick = async () => {
      save.disabled = true
      result.textContent = tr('正在导出…','Exporting…')
      try {
        const state = await window.DshSkinLibrary.saveSkill(data.zip,kind)
        result.textContent = state === 'saved' ? tr('已保存技能包','Skill saved') :
          state === 'cancelled' ? tr('已取消','Cancelled') : tr('已请求下载','Download requested')
      } catch (error) {
        result.textContent = error.message === 'unsupported' ? tr('请更新 App 或复制说明。','Update the app or copy the instructions.') :
          tr('导出失败，请稍后重试或复制说明。','Export failed. Retry or copy the instructions.')
      } finally { save.disabled = false }
    }
    buttons.append(copy,save)
    if (page && inspectExample) {
      const example = authorNode('button','dsr-skin-button',tr('试用「电脑速览」示例','Try system example'))
      example.type = 'button'
      example.onclick = () => {
        if (!data?.example) return
        const bytes = Uint8Array.from(atob(data.example),c => c.charCodeAt(0))
        inspectExample(new File([bytes],'system.dshui'))
      }
      buttons.append(example)
      const studio = authorNode('button','dsr-skin-button',tr('试用「书房工作台」三页组合包','Try studio with three pages and a skin'))
      studio.type = 'button'
      studio.onclick = () => {
        if (!data?.studio) return
        const bytes = Uint8Array.from(atob(data.studio),c=>c.charCodeAt(0))
        inspectExample(new File([bytes],'studio.dshpack'))
      }
      buttons.append(studio)
    }
    panel.append(help,buttons,result,manual)
    box.append(toggle,panel)
    return box
  }

  function customGroup({ body, dialog, node, en, themes, label, filters, companion }) {
    const tr = (zh, english) => en ? english : zh
    const group = node('section', 'dsr-theme-group')
    group.dataset.group = 'custom'
    group.setAttribute('aria-label', tr('我的皮肤', 'My skins'))
    const note = node('p', 'dsr-theme-hint', library.profile ? tr(
      '用 /dsh-remote-skin 制作皮肤。保存到本机 DSH 配置，重启后可继续使用。',
      'Create with /dsh-remote-skin. Saved in this computer’s DSH profile across restarts.') : tr(
      '在 DSH 中用 /dsh-remote-skin 制作皮肤。仅保存在此 App 或当前网站，换设备前请导出。',
      'Create with /dsh-remote-skin in DSH. Stored only in this app or site. Export before switching devices.'))
    const input = node('input')
    input.type = 'file'
    input.hidden = true
    input.accept = '.json,application/json'
    const status = node('div', 'dsr-skin-status')
    status.setAttribute('role', 'status')
    const rows = node('div', 'dsr-skin-rows')
    const pending = node('div', 'dsr-skin-pending')
    let saved = [], revision, busy = false
    const message = text => { status.textContent = text }
    async function run(fn) {
      if (busy) return
      busy = true
      const waiting = [...group.querySelectorAll('button:enabled')].filter(el => !el.closest('.dsr-skin-agent:not(.dsr-examples)'))
      if (fn !== refresh) waiting.push(...filters.children)
      for (const button of waiting) button.disabled = true
      group.setAttribute('aria-busy', 'true')
      try { await fn() }
      catch (error) {
        const reason = {
          changed: tr('皮肤已变化，请重新打开选择器。', 'Skin changed. Reopen the picker.'),
          limit: tr('皮肤库已满，请先导出并移除一套。', 'Storage full. Export and remove a skin first.'),
          storage: tr('无法保存选择，请检查本地存储权限或空间。', 'Check storage access and free space.'),
          example: tr('示例加载失败，请稍后重试。', 'Could not load this example. Try again later.'),
          export: tr('无法导出，请稍后重试。', 'Export failed. Try again later.')
        }[error?.message]
        message(reason || tr('皮肤库不可用，请检查本地存储权限或空间。', 'Skin storage unavailable. Check permissions or free space.'))
        status.scrollIntoView({ block:'nearest' })
      } finally {
        busy = false
        for (const button of waiting) button.disabled = false
        group.removeAttribute('aria-busy')
      }
    }
    function button(text, fn, primary = false) {
      const el = node('button', 'dsr-skin-button' + (primary ? ' primary' : ''), text)
      el.type = 'button'
      el.addEventListener('click', () => run(fn))
      return el
    }
    const labels = {
      wallpaper:['壁纸','Wallpaper'], portrait:['立绘','Portrait'], avatar:['头像','Avatar'],
      landscape:['横屏壁纸','Landscape wallpaper'], hero:['平板首页插画','Tablet illustration'],
      badge:['设置角标','Settings badge'], idle:['空任务插画','Idle task art'],
      homeWall:['会话列表背景','Chats background'], chatWall:['聊天背景','Chat background'],
      filesWall:['文件背景','Files background'], devicesWall:['设备背景','Devices background'], moreWall:['更多背景','More background'],
      thinking:['思考表情','Thinking'], working:['执行表情','Working'], done:['完成表情','Done'], error:['出错表情','Error'],
      chatActive:['会话选中','Active chats'], filesActive:['文件选中','Active files'],
      devicesActive:['设备选中','Active devices'], moreActive:['更多选中','Active more'],
      chat:['会话','Chats'], files:['文件','Files'], devices:['设备','Devices'], more:['更多','More'],
      commands:['指令','Commands'], attachment:['附件','Attachment'], send:['发送','Send'],
      back:['返回','Back'], host:['主机与连接','Hosts'], relay:['云中转','Relay'],
      pages:['自定义页面','Pages'], plugins:['插件','Plugins'], schedule:['自动化','Schedule'],
      receipts:['审批与回执','Receipts'], general:['外观与输入','Appearance'],
      model:['模型','Model'], notify:['通知','Notifications'], about:['关于','About']
    }
    const pack = window.DshSkinPack
    function layoutWall(el, options) {
      for (const [key, value] of Object.entries(pack.wallStyle(options)))
        el.style.setProperty('--dsr-wall-' + key, String(value))
    }
    const motifLabels = { contour:['远山','Hills'], tide:['鲸尾与海浪','Waves'], score:['乐谱与音轨','Music'],
      route:['线路与城市','City'], none:['无装饰','None'] }
    const systemPalette = () => system() === 'light' ? 'light' : 'dark'
    function preview(skin, wide = document.body.classList.contains('pad'), mode = systemPalette(), slot = '') {
      skin = pack.variant(skin,mode)
      const el = node('div', 'dsr-skin-preview')
      const { background, panel, accent, text, onAccent, muted } = skin.colors
      el.style.background = background
      el.style.color = text
      const wallpaper = (wide && skin.images?.landscape) || (pack.isWall(slot) ? skin.images?.[slot] :
        (skin.images?.chatWall || skin.images?.homeWall)) || skin.images?.wallpaper
      if (wallpaper) {
        const wall = node('div', 'dsr-skin-wall')
        wall.style.setProperty('--dsr-skin-wallpaper', 'url("' + wallpaper + '")')
        layoutWall(wall, (wide && skin.images?.landscape && skin.landscapeLayout) || skin.wallpaper)
        el.append(wall)
      }
      const sample = node('span', 'dsr-skin-sample')
      sample.style.background = panel
      sample.style.borderRadius = (skin.radius ?? 14) + 'px'
      const desc = node('small', '', skin.id + ' · ' + tr('格式 v','Format v') + skin.version + ' · ' + tr('修订 ','Rev. ') + skin.revision)
      desc.style.color = muted
      const chip = node('i', '', tr('新会话', 'New chat'))
      chip.style.background = accent
      chip.style.color = onAccent
      sample.append(node('strong', '', skin.name), desc, chip)
      el.append(sample)
      if (skin.version === 3 && !wide) {
        const surface = (element, part) => {
          const p = skin.components?.[part] || {}
          Object.assign(element.style, { background:p.fill || (part === 'button' ? accent : panel),
            borderRadius:(p.radius ?? skin.radius ?? 14)+'px', border:'1px solid '+(p.line || 'transparent'),
            boxShadow:pack.shadows[p.shadow || 'none'] })
        }
        el.classList.add('dsr-skin-chat')
        surface(sample,'card')
        chip.remove()
        const face = skin.images?.[pack.states.includes(slot) ? slot : 'avatar'] || skin.images?.avatar
        if (face) {
          const img = node('img')
          img.src = face
          img.alt = ''
          sample.prepend(img)
        }
        if (skin.images?.portrait) {
          const art = node('div','dsr-mini-art')
          const c = skin.character || {}
          art.dataset.motion = c.motion || 'none'
          Object.assign(art.style,{backgroundImage:'url("'+skin.images.portrait+'")',backgroundPosition:(c.x ?? 96)+'% '+(c.y ?? 94)+'%',
            backgroundSize:(c.width ?? 54)+'% auto',opacity:String((c.opacity ?? 22)/100)})
          el.append(art)
        }
        const t = skin.typography || {}
        el.style.gap = ({compact:5,normal:9,relaxed:13})[t.density || 'normal']+'px'
        for (const [part,caption] of [['user',tr('今天做什么？','What’s next?')],['assistant',tr('一起完成今天的计划。','Let’s plan the day.')],['composer',tr('输入消息','Message')]]) {
          const bubble = node('div','dsr-mini-'+part,caption)
          surface(bubble,part)
          bubble.style.fontSize = (t.scale ?? 100)*.13+'px'
          bubble.style.lineHeight = (t.lineHeight ?? 162)/100
          if (part === 'composer') {
            chip.textContent = tr('发送','Send')
            surface(chip,'button')
            bubble.append(chip)
          }
          el.append(bubble)
        }
      }
      const src = (wide && skin.images?.hero) || skin.images?.portrait || skin.images?.hero
      if (src && (wide || skin.version !== 3)) {
        const art = node('img', 'dsr-skin-art')
        art.src = src
        art.alt = ''
        el.append(art)
      }
      const icons = node('div','dsr-skin-icons')
      for (const slot of pack.allSlots) {
        if (pack.isWall(slot) || pack.isArt(slot) || !skin.images?.[slot]) continue
        const img = node('img')
        img.src = skin.images[slot]
        img.alt = img.title = tr(...labels[slot])
        icons.append(img)
      }
      if (icons.childElementCount) {
        const nav = skin.components?.nav || {}
        icons.style.background = nav.fill || panel
        if (skin.components?.nav) Object.assign(icons.style, {borderRadius:(nav.radius ?? skin.radius ?? 14)+'px',
          border:'1px solid '+(nav.line || 'transparent'), boxShadow:pack.shadows[nav.shadow || 'none']})
        el.append(icons)
      }
      return el
    }
    function inspectPreview(skin) {
      if (skin.version !== 3) return preview(skin)
      const box = node('div'), controls = node('div','dsr-preview-controls'), sample = node('div')
      let mode = skin.alternate ? systemPalette() : skin.mode
      const slot = node('select')
      slot.setAttribute('aria-label',tr('预览素材','Preview artwork'))
      for (const key of ['',...pack.states,...pack.pageWalls,'landscape']) {
        if (key && !skin.images?.[key]) continue
        const option = node('option','',key ? tr(...labels[key]) : tr('聊天预览','Chat preview'))
        option.value = key
        slot.append(option)
      }
      const render = () => sample.replaceChildren(preview(skin,slot.value === 'landscape',mode,slot.value))
      if (skin.alternate) {
        const toggle = node('button','dsr-skin-button')
        toggle.type = 'button'
        const update = () => {
          toggle.textContent = mode === 'light' ? tr('看深色','Show dark') : tr('看浅色','Show light')
        }
        toggle.onclick = () => { mode = mode === 'light' ? 'dark' : 'light'; update(); render() }
        update()
        controls.append(toggle)
      }
      slot.onchange = render
      if (slot.options.length > 1) controls.append(slot)
      if (controls.childElementCount) box.append(controls)
      box.append(sample)
      render()
      return box
    }
    function edit(old, copy) {
      message('')
      const light = { background:'#EDF5F4', panel:'#FFFFFF', text:'#162F33', muted:'#48635F', accent:'#056358', onAccent:'#FFFFFF' }
      const dark = { background:'#0B1517', panel:'#162327', text:'#F4FEFF', muted:'#B4C7CA', accent:'#7CDEC9', onAccent:'#112220' }
      const draft = old ? { ...old.skin, revision:old.skin.revision + 1 } : copy ? {
        ...copy, id:'local-' + Date.now().toString(36), revision:1, name:copy.name + tr(' · 副本',' · Copy')
      } : {
        schema:'dsh-skin', version:1, id:'local-' + Date.now().toString(36), revision:1,
        name:tr('我的新皮肤','My new skin'), mode:'light', colors:light
      }
      // Never change the selected skin or its alternate palette until Save succeeds.
      for (const key of ['components','alternate','typography','character'])
        if (draft[key]) draft[key] = JSON.parse(JSON.stringify(draft[key]))
      draft.images = { ...draft.images }
      draft.wallpaper = { ...pack.wallDefaults, ...draft.wallpaper }
      draft.landscapeLayout = { ...pack.wallDefaults, ...(draft.landscapeLayout || draft.wallpaper) }
      const editor = node('section', 'dsr-skin-editor')
      const name = node('input')
      name.maxLength = 40
      name.value = draft.name
      name.setAttribute('aria-label', tr('皮肤名称','Skin name'))
      const sample = node('div')
      const error = node('div','dsr-skin-error')
      error.setAttribute('role','alert')
      const field = (key, title, entries) => {
        const select = node('select')
        select.name = key
        select.setAttribute('aria-label', title)
        for (const [value, caption] of Object.entries(entries)) {
          const option = node('option','',tr(...caption))
          option.value = value
          select.append(option)
        }
        return select
      }
      const top = node('div','dsr-edit-line')
      top.append(name)
      if (!old && !copy) {
        const mode = field('mode',tr('底色','Palette'),{light:['浅色','Light'],dark:['深色','Dark']})
        mode.onchange = () => {
          draft.mode = mode.value
          if (alternate) {
            const previous = {colors:draft.colors,components:draft.components}
            draft.colors = alternate.colors
            draft.components = alternate.components
            alternate = previous
          } else draft.colors = mode.value === 'dark' ? dark : light
          render()
        }
        top.append(mode)
      }
      const decor = node('label','dsr-edit-line')
      const motif = field('motif',tr('平板装饰','Tablet motif'),motifLabels)
      motif.value = draft.motif || 'contour'
      motif.onchange = () => {
        draft.motif = motif.value
        draft.version = Math.max(2,draft.version)
        render()
      }
      decor.append(node('span','',tr('平板装饰','Tablet motif')),motif)
      const target = field('slot',tr('要更换的图片','Choose a slot'),labels)
      const layout=()=>target.value==='landscape'?draft.landscapeLayout:draft.wallpaper
      const size=field('size',tr('预览尺寸','Preview size'),{
        phone:['手机预览','Phone preview'],tablet:['横屏预览','Tablet preview']
      })
      size.value=document.body.classList.contains('pad')?'tablet':'phone'
      top.append(size)
      const file = node('input')
      file.type = 'file'
      file.accept = 'image/png,image/jpeg,image/webp'
      file.hidden = true
      const choose = button(tr('选择图片','Choose image'), () => { file.value = ''; file.click() })
      const clear = button(tr('清除','Clear'), () => { delete draft.images[target.value]; render() })
      const line = node('div','dsr-edit-line')
      line.append(target, choose, clear, file)
      const controls = node('div','dsr-skin-adjust')
      const fit = field('fit',tr('壁纸显示','Wallpaper fit'),{
        cover:['铺满裁剪','Cover'], contain:['完整显示','Contain'], tile:['平铺纹理','Tile']
      })
      fit.value = draft.wallpaper.fit
      controls.append(fit)
      const sliders = {}
      for (const [key, title] of Object.entries({
        opacity:tr('不透明度','Opacity'), x:tr('水平位置','Horizontal'), y:tr('垂直位置','Vertical'), tileSize:tr('平铺宽度','Tile width')
      })) {
        const label = node('label','',title)
        const range = node('input'), output = node('output')
        range.type = 'range'
        range.name = key
        range.min = key === 'tileSize' ? 32 : 0
        range.max = key === 'tileSize' ? 512 : 100
        range.value = draft.wallpaper[key]
        range.oninput = () => {
          layout()[key] = Number(range.value)
          output.textContent = range.value + (key === 'tileSize' ? 'px' : '%')
          const wall = sample.querySelector('.dsr-skin-wall')
          if (wall) layoutWall(wall, layout())
        }
        range.oninput()
        label.append(range, output)
        sliders[key] = label
        controls.append(label)
      }
      const advanced = node('details','dsr-advanced')
      advanced.append(node('summary','',tr('组件、角色与排版','Components, character and text')+' · v3'))
      const palette = field('palette',tr('编辑配色','Edit palette'),{light:['浅色','Light'],dark:['深色','Dark']})
      const dual = node('input')
      dual.type = 'checkbox'
      dual.checked = !!draft.alternate
      palette.value = dual.checked ? systemPalette() : draft.mode
      const both = node('label','dsr-edit-line',tr('跟随系统切换','Follow system'))
      both.prepend(dual)
      const toolbar = node('div','dsr-edit-line')
      toolbar.append(both,palette)
      const part = field('part',tr('组件','Component'),{
        user:['我的气泡','My bubble'],assistant:['助手气泡','Assistant bubble'],composer:['输入框','Composer'],
        button:['发送按钮','Send'],card:['会话卡片','Session card'],nav:['导航栏','Navigation']
      })
      const reset = button(tr('恢复默认','Reset part'),() => {
        const selected = selectedPalette()
        if (selected.components) delete selected.components[part.value]
        render()
      })
      const parts = node('div','dsr-edit-line')
      parts.append(part,reset)
      const selectedPalette = () => draft.alternate && palette.value !== draft.mode ? draft.alternate : draft
      const swatches = node('div','dsr-base-colors')
      for (const [key,title] of Object.entries({
        background:['背景','Page'],panel:['面板','Panel'],text:['正文','Text'],
        muted:['辅助文字','Muted'],accent:['强调色','Accent'],onAccent:['按钮文字','On accent']
      })) {
        const label = node('label','',tr(...title)), input = node('input')
        input.type = 'color'
        input.name = key
        input.oninput = () => {
          const selected = selectedPalette()
          selected.colors = {...selected.colors,[key]:input.value}
          render()
        }
        label.prepend(input)
        swatches.append(label)
      }
      const updatePart = patch => {
        const components = selectedPalette().components ||= {}
        components[part.value] = {...components[part.value],...patch}
        draft.version = 3
        render()
      }
      const colors = node('div','dsr-edit-line dsr-paints')
      const paints = {}
      for (const [key,caption] of [['fill',tr('填充','Fill')],['line',tr('描边','Stroke')]]) {
        const label = node('label','',caption)
        const input = paints[key] = node('input')
        input.type = 'color'
        input.name = key
        input.oninput = () => updatePart({[key]:input.value})
        label.append(input)
        colors.append(label)
      }
      const shadow = field('shadow',tr('阴影','Shadow'),{none:['无阴影','None'],soft:['柔和','Soft'],raised:['浮起','Raised']})
      shadow.onchange = () => updatePart({shadow:shadow.value})
      colors.append(shadow)
      const slidersV3 = node('div','dsr-skin-adjust')
      const syncFields = []
      function slider(key, title, low, high, value, change, suffix = '%') {
        const label = node('label','',title)
        const range = node('input'), out = node('output')
        range.type = 'range'
        range.name = key
        range.min = low
        range.max = high
        range.oninput = () => change(Number(range.value))
        syncFields.push(() => {
          range.value = value()
          out.textContent = range.value + suffix
        })
        label.append(range,out)
        slidersV3.append(label)
      }
      const partStyle = () => selectedPalette().components?.[part.value] || {}
      slider('radius',tr('圆角','Radius'),0,28,() => partStyle().radius ?? draft.radius ?? 14,radius => updatePart({radius}),'px')
      const updateShared = (group,key,value) => {
        draft.version = 3
        draft[group] = {...draft[group],[key]:value}
        render()
      }
      for (const [group,key,title,min,max,initial] of [
        ['typography','scale',tr('正文字号','Text size'),90,115,100],['typography','lineHeight',tr('行高','Leading'),140,190,162],
        ['character','width',tr('立绘宽度','Art size'),20,80,54],['character','x',tr('水平位置','Art X'),0,100,96],
        ['character','y',tr('垂直位置','Art Y'),0,100,94],['character','opacity',tr('立绘浓度','Opacity'),0,40,22]
      ]) slider(group+'-'+key,title,min,max,() => draft[group]?.[key] ?? initial,value => updateShared(group,key,value))
      const density = field('density',tr('消息间距','Spacing'),{compact:['紧凑','Compact'],normal:['标准间距','Normal'],relaxed:['宽松','Relaxed']})
      const motion = field('motion',tr('立绘动效','Motion'),{none:['静止','Still'],float:['轻浮动','Float'],breathe:['呼吸','Breathe']})
      density.value = draft.typography?.density || 'normal'
      motion.value = draft.character?.motion || 'none'
      density.onchange = () => updateShared('typography','density',density.value)
      motion.onchange = () => updateShared('character','motion',motion.value)
      const options = node('div','dsr-edit-line')
      options.append(density,motion)
      advanced.append(toolbar,swatches,parts,colors,slidersV3,options,node('small','',tr('组件按浅深色分别调整。字号、间距和立绘共用。','Style each palette separately. Text, spacing and artwork are shared.')))
      let alternate = draft.alternate
      dual.onchange = () => {
        if (dual.checked) {
          draft.alternate = alternate || { colors:draft.mode === 'light' ? dark : light }
          draft.version = 3
        } else {
          alternate = draft.alternate
          delete draft.alternate
        }
        palette.value = draft.mode
        render()
      }
      const render = () => {
        error.textContent = ''
        if (!dual.checked) palette.value = draft.mode
        palette.disabled = !dual.checked
        const mode = top.querySelector('[name=mode]')
        if (mode) mode.disabled = dual.checked
        const style = partStyle(), base = selectedPalette().colors
        for (const input of swatches.querySelectorAll('input')) input.value = base[input.name]
        paints.fill.value = style.fill || (part.value === 'button' ? base.accent : base.panel)
        paints.line.value = style.line || base.panel
        shadow.value = style.shadow || 'none'
        for (const sync of syncFields) sync()
        const wide = size.value==='tablet'
        sample.className='dsr-size-'+size.value
        sample.replaceChildren(preview(draft, wide, palette.value, target.value))
        fit.value=layout().fit
        for (const [key,label] of Object.entries(sliders)) {
          label.querySelector('input').value=layout()[key]
          label.querySelector('output').textContent=layout()[key]+(key==='tileSize'?'px':'%')
        }
        clear.hidden = !draft.images[target.value]
        controls.hidden = !pack.isWall(target.value) || !draft.images[target.value] || (wide && !!draft.images.landscape)!==(target.value==='landscape')
        sliders.tileSize.hidden = fit.value !== 'tile'
        for (const option of target.options) {
          option.textContent = (draft.images[option.value] ? '✓ ' : '') + tr(...labels[option.value])
        }
      }
      palette.onchange = part.onchange = render
      fit.onchange = () => { layout().fit = fit.value; render() }
      name.oninput = () => {
        draft.name = name.value.trim()
        sample.querySelector('strong').textContent = draft.name
      }
      size.onchange = render
      target.onchange = () => {
        size.value=pack.tabletSlots.includes(target.value)?'tablet':'phone'
        render()
      }
      file.onchange = () => run(async () => {
        if (!file.files[0]) return
        const slot = target.value
        try {
          const data = await library.artwork(file.files[0], slot)
          if (pack.tabletSlots.includes(slot)) draft.version = Math.max(2,draft.version)
          if (pack.v3Slots.includes(slot)) draft.version = 3
          draft.images[slot] = data
          render()
        } catch {
          error.textContent = tr('请选择可读取的 PNG、JPEG 或 WebP 图片，最大 16 MiB。','Choose a readable PNG, JPEG or WebP up to 16 MiB.')
        }
      })
      const actions = node('div','dsr-skin-actions')
      actions.append(button(tr('取消','Cancel'), () => { pending.replaceChildren(); create.focus() }),
        button(tr('保存并应用','Save and apply'), async () => {
          const skin = { ...draft }
          if (!Object.keys(skin.images).some(pack.isWall)) delete skin.wallpaper
          if (!skin.images.landscape) delete skin.landscapeLayout
          const text = JSON.stringify(skin)
          try { pack.parse(text) } catch (err) {
            const normal = err.message.startsWith('images.') && err.message.slice(7)
            error.textContent = err.message === '2 MiB' ? tr('超过 2 MiB，请减少图片或缩小原图。','Over 2 MiB. Use smaller or fewer images.')
              : normal && skin.images[normal+'Active'] && !skin.images[normal]
                ? tr('请先添加常态图标 · ','Add the default icon first · ') + tr(...labels[normal])
              : err.message.includes('< 4.5') ? tr('颜色对比度不足 · ','Low contrast · ')+err.message
              : tr('请检查皮肤内容 · ','Check skin field · ') + err.message
            return
          }
          const installed = await library.change(library.key(skin), old?.current, 'install', text, revision)
          if (dialog.open) apply(installed)
        }, true))
      editor.append(top, sample, node('small','',tr('选择位置，再添加本地图片。图片会缩放并随皮肤导出。','Pick a slot and a local image. Images are resized and included in exports.')),
        line, controls, decor, advanced, error, actions)
      pending.replaceChildren(editor)
      render()
      editor.scrollIntoView({block:'nearest'})
      target.focus({preventScroll:true})
    }
    function apply(skin) {
      set(library.key(skin), skin)
      dialog.close()
    }
    async function downloadSkin(skin) {
      message(tr('正在导出…', 'Exporting…'))
      const result = await library.save(skin)
      message(result === 'saved' ? tr('已保存', 'Saved') : result === 'cancelled'
        ? tr('已取消', 'Cancelled') : tr('已请求下载', 'Download requested'))
    }
    function examples() {
      const box = node('section','dsr-skin-agent dsr-examples')
      const toggle = node('button','dsr-agent-toggle',tr('从官方示例开始','Start from an official example'))
      const panel = node('div')
      const grid = node('div','dsr-example-grid')
      const detail = node('div')
      detail.setAttribute('aria-live','polite')
      panel.hidden = true
      panel.id = 'dsr-example-panel'
      toggle.type = 'button'
      toggle.setAttribute('aria-controls',panel.id)
      toggle.setAttribute('aria-expanded','false')
      toggle.onclick = () => {
        panel.hidden = !panel.hidden
        toggle.setAttribute('aria-expanded',String(!panel.hidden))
      }
      for (const {id,sw} of [{id:'harbor',sw:['#2655C6']}, ...themes]) {
        if (id !== 'harbor' && !VALID.includes(id)) continue
        const pick = button(id === 'harbor' ? tr('晴港 · v3','Harbor · v3') : label(id), async () => {
          message('')
          const previous = grid.querySelector('[aria-pressed="true"]')
          previous?.setAttribute('aria-pressed','false')
          detail.replaceChildren(node('p','',tr('正在准备示例…','Preparing sample…')))
          let skin
          try { skin = await library.official(id,assetBase || document.baseURI) }
          catch { detail.replaceChildren(); throw new Error('example') }
          if (!dialog.open) return
          pick.setAttribute('aria-pressed','true')
          const actions = node('div','dsr-skin-actions')
          actions.append(button(tr('导出示例包','Export example'), () => downloadSkin(skin)),
            button(tr('用副本新建','Customize a copy'), () => {
              panel.hidden = true
              toggle.setAttribute('aria-expanded','false')
              edit(null,skin)
            },true))
          detail.replaceChildren(inspectPreview(skin),actions)
          detail.scrollIntoView({block:'nearest'})
        })
        pick.dataset.example = id
        pick.setAttribute('aria-pressed','false')
        const dot = node('i')
        dot.style.background = sw[sw.length-1]
        pick.prepend(dot)
        grid.append(pick)
      }
      panel.append(node('p','',tr('包含配色、图片和平板装饰。内置专属动效不随包导出。','Includes colors, artwork and tablet motifs. Built-in animations stay in the app.')), grid, detail)
      box.append(toggle,panel)
      return box
    }
    async function refresh() {
      pending.replaceChildren()
      message(tr('正在读取皮肤…', 'Loading skins…'))
      retry.hidden = true
      const result = await library.list().catch(error => { retry.hidden = false; throw error })
      saved = result.rows
      revision = result.revision
      if (!dialog.open) return
      browse.disabled = false
      create.disabled = false
      message(saved.length ? tr('已保存的皮肤', 'Saved skins') + ' · ' + saved.length : '')
      rows.replaceChildren()
      for (const { id, current, previous, skin } of saved) {
        const row = node('section', 'dsr-skin-row')
        const actions = node('div', 'dsr-skin-actions')
        if (skin) {
          row.append(preview(skin))
          const use = button(id === get() ? tr('当前使用', 'Current') : tr('应用', 'Apply'), async () => {
            const fresh = await library.change(id, current, 'select', undefined, revision)
            if (dialog.open) apply(fresh)
          }, true)
          use.disabled = id === get()
          actions.append(use, button(tr('导出', 'Export'), () => downloadSkin(skin)))
        } else row.append(node('span', '', tr('无法读取此版本', 'Unreadable version') + ' · ' + id))
        if (previous) actions.append(button(tr('回滚', 'Roll back'), async () => {
          if (!confirm(tr('恢复上次保存的版本？', 'Restore the previous version?'))) return
          const restored = await library.change(id, current, 'rollback', undefined, revision)
          if (store.get(KEY) === id) set(id, restored)
          await refresh()
        }))
        if (skin) actions.append(button(tr('编辑皮肤', 'Edit skin'), () => edit({ skin, current })))
        actions.append(button(tr('移除', 'Remove'), async () => {
          if (!confirm(tr('移除此皮肤及其备份？', 'Remove this skin and its backup?'))) return
          await library.change(id, current, 'remove', undefined, revision)
          if (store.get(KEY) === id) set(DEFAULT)
          await refresh()
        }))
        row.append(actions)
        rows.append(row)
      }
    }
    const browse = button(tr('导入皮肤', 'Import skin'), () => {
      pending.replaceChildren()
      message('')
      input.value = ''
      input.click()
    })
    browse.disabled = true
    input.addEventListener('change', () => run(() => inspectFile(input.files[0])))
    async function inspectFile(file, paired = false) {
      if (!file) return
      const warn = text => { message(text); status.scrollIntoView({block:'nearest'}) }
      if (/\.(dshui|dshpack)$/i.test(file.name)) return warn(tr('页面包或组合包请在电脑管理页「管理页面包」中导入。','Import .dshui or .dshpack in Manage packages on the host.'))
      if (/\.zip$/i.test(file.name)) return warn(tr('请先解压 Skill 包，按 SKILL.md 制作 .dshskin.json。','Unzip the skill and follow SKILL.md to build a .dshskin.json.'))
      let data
      try { data = await library.inspect(file) }
      catch (error) {
        const field = error.message || ''
        const reason = field === '2 MiB' ? tr('请压缩图片，将成品控制在 2 MiB 以内。','Reduce images to keep the package within 2 MiB.')
          : field.includes('< 4.5') ? tr('请提高这两种颜色的对比度。','Increase the contrast between these colors.')
          : field.startsWith('images') ? tr('检查图片格式和尺寸，源稿需先打包嵌入图片。','Check image type and dimensions. Pack the source to embed images.')
          : tr('请选择打包完成的 UTF-8 .dshskin.json 文件。','Choose a finished UTF-8 .dshskin.json file.')
        warn(tr('导入失败 · ','Import failed · ') + field + '　' + reason)
        return
      }
      if (!dialog.open) return
      const { id, skin, text } = data
      const old = saved.find(row => row.id === id)
      const difference=old?.skin ? skin.revision-old.skin.revision : null
      const summary=difference===null?'': (difference<0?tr('导入较旧版本','Older version'):difference===0?tr('替换相同修订','Same revision'):tr('更新皮肤','Update skin'))+
        ' · '+old.skin.revision+' → '+skin.revision+'。'
      const prompt = old ? summary+tr('将替换同 ID 的皮肤，保留上一版供回滚。', 'Replaces the same ID. Keeps one backup.')
        : tr('确认导入此皮肤？', 'Import this skin?')
      const actions = node('div', 'dsr-skin-actions')
      actions.append(button(tr('取消', 'Cancel'), () => { if (paired) return dialog.close(); pending.replaceChildren(); browse.focus() }),
        button(old ? tr('替换并应用', 'Replace and apply') : tr('导入并应用', 'Import and apply'), async () => {
          const installed = await library.change(id, old?.current, 'install', text, revision)
          pending.replaceChildren()
          if (dialog.open) apply(installed)
        }, true))
      const intro = paired ? tr('配套皮肤可选，取消后仍可使用全部页面。','The skin is optional. All pages work without it. ') : ''
      pending.replaceChildren(node('p', '', intro + prompt), inspectPreview(skin), actions)
      actions.lastChild.focus()
    }
    const create = button(tr('用图片新建', 'Create from images'), () => edit())
    create.disabled = true
    const retry = button(tr('重试', 'Retry'), refresh)
    group.append(note, input, browse, create, examples(), authoringTools(tr, 'skin'), status, retry, pending, rows)
    body.append(group)
    if (companion) run(async () => {
      await refresh()
      if (dialog.open) await inspectFile(new Blob([JSON.stringify(companion)],{type:'application/json'}),true)
    })
    else run(refresh)
  }

  function openPicker({ themes, current = get(), label, lang = 'zh', onSelect = set, companion }) {
    if (picker?.open) return
    const en = lang === 'en'
    const node = (tag, className, text) => {
      const el = document.createElement(tag)
      if (className) el.className = className
      if (text != null) el.textContent = text
      return el
    }
    const dialog = node('dialog', 'dsr-theme-picker')
    picker = dialog
    dialog.setAttribute('aria-labelledby', 'dsr-theme-title')
    const header = node('div', 'dsr-theme-header')
    const title = node('h2', '', en ? 'Choose a skin' : '选择皮肤')
    title.id = 'dsr-theme-title'
    const heading = node('div')
    const active = node('p', 'dsr-theme-current')
    heading.append(title, active)
    const close = node('button', 'dsr-theme-close')
    close.type = 'button'
    close.setAttribute('aria-label', en ? 'Close' : '关闭')
    close.addEventListener('click', () => dialog.close())
    header.append(heading, close)
    const filters = node('div', 'dsr-theme-filters')
    filters.setAttribute('role', 'group')
    filters.setAttribute('aria-label', en ? 'Filter skins' : '筛选皮肤')
    const body = node('div', 'dsr-theme-groups')
    const grid = node('div', 'dsr-theme-grid')
    const appearance = node('section','dsr-theme-appearance')
    const trio = node('div','dsr-theme-trio')
    appearance.append(node('h3','',en ? 'Appearance' : '外观'),trio,
      node('p','',en ? 'Tap a preview to apply it.' : '轻点预览来切换当前皮肤。'))
    const custom = node('div')
    body.append(appearance, grid, custom)
    let selecting = false
    for (const group of GROUPS) {
      for (const id of group.themes) {
        const theme = themes.find(item => item.id === id)
        if (!theme) continue
        const name = label(theme.id)
        const card = node('button', 'dsr-theme-card')
        card.type = 'button'
        card.dataset.theme = theme.id
        card.dataset.mode = DARK.has(id) ? 'dark' : 'light'
        card.title = en ? group.en : group.zh
        card.setAttribute('aria-label', (en ? 'Apply ' : '应用') + name)
        for (const [index, color] of theme.sw.entries()) card.style.setProperty('--preview-' + index, color)
        const preview = node('span', 'dsr-theme-preview')
        preview.setAttribute('aria-hidden', 'true')
        const img = node('img', ART[id] ? 'dsr-theme-art' : 'dsr-theme-landscape')
        img.alt = ''
        img.decoding = 'async'
        img.loading = 'lazy'
        img.addEventListener('error', () => img.remove(), { once: true })
        img.src = new URL('skins/' + (ART[id] || 'tablet/' + id + '.png'), assetBase || document.baseURI).href
        const mock = node('span', 'dsr-theme-mock')
        mock.append(node('i', 'dsr-theme-prompt'), node('i', 'dsr-theme-reply'), node('i', 'dsr-theme-input'))
        preview.append(img, mock)
        const caption = node('span', 'dsr-theme-caption')
        caption.append(node('span', 'dsr-theme-name', name), node('span', 'dsr-theme-check'))
        card.append(preview, caption)
        card.addEventListener('click', async () => {
          if (selecting) return
          selecting = true
          try { if (library?.profile) await library.deselect() }
          catch {
            selecting = false
            window.alert(en ? 'Could not update this profile. Reload and try again.' : '无法更新当前配置，请刷新后重试。')
            return
          }
          onSelect(theme.id)
          dialog.close()
        })
        grid.append(card)
      }
    }
    const portrait = !!document.querySelector('body.phone-portrait')
    if (portrait) {
      for (const id of ['light','default','fish']) {
        const card = grid.querySelector('[data-theme="' + id + '"]')
        if (!card) continue
        const tile = node('button','dsr-theme-tile')
        tile.type = 'button'
        tile.dataset.appearance = id
        const sample = node('span','dsr-theme-sample')
        sample.setAttribute('aria-hidden','true')
        sample.append(node('b','',en ? 'Chats' : '会话'),node('i'),node('i'),node('i'))
        tile.append(sample,node('span','',label(id)),node('i','dsr-theme-check'))
        tile.addEventListener('click', () => card.click())
        trio.append(tile)
      }
    }
    function markCurrent(id) {
      for (const tile of trio.children) tile.setAttribute('aria-pressed',String(tile.dataset.appearance === id))
      const name = currentSkin()?.name || label(id)
      active.textContent = (en ? 'Current · ' : '当前使用 · ') + name
      active.title = name
      for (const card of grid.children) {
        const selected = card.dataset.theme === id
        card.setAttribute('aria-pressed', String(selected))
      }
    }
    function filter(mode) {
      if (selecting) return
      for (const btn of filters.children) btn.setAttribute('aria-pressed', String(btn.dataset.filter === mode))
      grid.hidden = mode === 'custom'
      appearance.hidden = !portrait || mode !== 'all'
      custom.hidden = !grid.hidden
      for (const card of grid.children) card.hidden = mode !== 'all' && card.dataset.mode !== mode
      // Mount once per dialog. Browsing built-ins must not discard an edit.
      if (grid.hidden && !custom.firstChild) customGroup({ body: custom, dialog, node, en, themes, label, filters, companion })
      body.scrollTop = 0
    }
    const modes = [['all', '全部', 'All'], ['light', '浅色', 'Light'], ['dark', '深色', 'Dark']]
    if (library) modes.push(['custom', '我的皮肤', 'My skins'])
    for (const [mode, zh, english] of modes) {
      const btn = node('button', 'dsr-theme-filter', en ? english : zh)
      btn.type = 'button'
      btn.dataset.filter = mode
      btn.addEventListener('click', () => filter(mode))
      filters.append(btn)
    }
    dialog.append(header, filters, body)
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return
      const rect = dialog.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
    })
    const syncCurrent = () => markCurrent(get())
    window.addEventListener('dsh-theme-change', syncCurrent)
    dialog.addEventListener('close', () => {
      window.removeEventListener('dsh-theme-change', syncCurrent)
      dialog.remove()
      if (picker === dialog) picker = null
    }, { once: true })
    document.body.append(dialog)
    markCurrent(current)
    dialog.showModal()
    filter(companion || currentSkin() ? 'custom' : 'all')
    close.focus({ preventScroll: true })
    const selected = grid.querySelector('[aria-pressed="true"]')
    if (selected) body.scrollTop = Math.max(0, selected.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom + 12)
  }

  applyCurrent()
  window.DSHTheme = { KEY, DEFAULT, VALID, system, get, set: id => set(id), applyCurrent, currentSkin,
    openPicker, authoringTools, isPicking: () => !!picker?.open, clearSkins: () => library?.clear() }
})()
