/* Local owner controls for third-party Remote UI grants. */
window.DshExtensionGrants = (() => {
  'use strict'
  function element(tag, text, cls) {
    const el = document.createElement(tag)
    if (text != null) el.textContent = text
    if (cls) el.className = cls
    return el
  }
  function button(text, click, cls) {
    const b = element('button',text,cls)
    b.type = 'button'
    b.addEventListener('click', click)
    return b
  }
  function displayVersion(item) {
    return item.extensionId.startsWith('dshui:') ? item.version.replace(/\.[a-f0-9]{24}$/,'') : item.version
  }
  function open(device, t, request) {
    const dialog = element('dialog',null,'eg')
    const heading = t('扩展授权','Extension access')
    dialog.setAttribute('aria-label',heading)
    const top = element('header'), pane = element('div',null,'eg-pane')
    const status = element('div',null,'eg-status')
    status.setAttribute('role','status')
    const title = element('div')
    const deviceLabel = element('small',device)
    title.append(element('h2',heading),deviceLabel)
    top.append(title,button(t('刷新','Reload'),()=>load()),button(t('关闭','Close'),()=>dialog.close()))
    dialog.append(top,status,pane)
    document.body.append(dialog)
    dialog.addEventListener('close',()=>dialog.remove(),{once:true})
    dialog.showModal()
    let state, busy = false
    async function load(change = {action:'list'}) {
      if (busy) return
      busy = true
      pane.inert = true
      status.textContent = t('正在同步…','Syncing…')
      status.classList.remove('eg-error')
      try {
        const response = await request({...change,revision:state?.revision})
        const data = await response.json().catch(()=>({}))
        if (!dialog.open) return
        if (!response.ok || !data.ok) {
          const messages = {
            INVALID_GRANT_FILE:t('授权文件格式异常或过大，已停止写入。','Invalid or oversized file. No changes made.'),
            DUPLICATE_CONTEXT:t('已有相同范围的授权，请编辑已有记录。','This scope already exists. Edit the existing grant.'),
            INVALID_GRANT:t('请检查方法、资源和范围 ID。','Check method, resource and scope IDs.'),
            GRANT_LIMIT:t('授权文件超过 64 KB，请先移除不再需要的规则。','Grant file exceeds 64 KB. Remove unused rules first.'),
            GRANTS_CHANGED:t('设备或授权已变化，请刷新后重试。','Settings changed. Reload before retrying.'),
            DEVICE_NOT_FOUND:t('设备密钥已移除，请关闭此窗口。','Device key removed. Close this window.')
          }
          status.classList.add('eg-error')
          status.textContent = messages[data.code] || (response.status === 403 || response.status === 401
            ? t('操作被拒绝，请在本机管理页检查登录和设备权限。','Access denied. Check local sign-in and device permissions.')
            : t('无法同步，请确认本机网关和插件已更新并运行。','Check that the local gateway and plugin are updated and running.'))
          return
        }
        state = data
        deviceLabel.textContent = device + ' · ' + (state.readOnly ? t('只读设备','Read-only device') : t('可读写设备','Read/write device'))
        status.textContent = change.action === 'list' ? '' : change.action === 'save'
          ? t('已保存。请在手机上刷新自定义页面列表。','Saved. Refresh Custom pages on your phone.')
          : t('已撤销，相关页面已关闭。','Revoked. Related pages closed.')
        render()
      } catch {
        status.classList.add('eg-error')
        status.textContent = t('未确认结果，请刷新核对。','Result unknown. Reload to verify.')
      } finally { busy = false; pane.inert = false }
    }
    function render() {
      pane.replaceChildren()
      const rules = element('section')
      rules.append(element('h3',t('已有授权','Current grants')+'  ·  '+state.grants.length))
      if (!state.grants.length) rules.append(element('small', t('尚未授权第三方扩展。内置扩展不受此列表影响。','No third-party access. Built-in extensions are unaffected.')))
      for (const grant of state.grants) {
        const ext = state.extensions.find(e=>e.extensionId===grant.extensionId && e.version===grant.version)
        const item = element('div',null,'eg-row'), info = element('div')
        const rights = Object.entries(grant.methods || {}).map(([id,effect])=>id+' ('+effect+')')
        const label = element('strong',(ext?.name || t('已停用或版本变更','Inactive or version changed'))+' · '+displayVersion(grant))
        label.title = grant.version
        info.append(label,
          element('small',grant.extensionId),
          element('small',Object.entries(grant.context).map(([k,v])=>k+' = '+v).join(' · ') || t('不传递上下文','No context shared')),
          element('small',ext?.skinName ? t('页面及配套皮肤 · ','Pages and optional skin · ')+ext.skinName
            : [...rights,...(grant.resources || [])].join(' · ') || t('仅查看页面','Page only')))
        item.append(info)
        if (ext && state.enabled) item.append(button(t('编辑','Edit'),()=>editor(grant)))
        item.append(button(t('撤销','Revoke'),()=>{
          if (confirm(t('撤销此授权并关闭这台设备上的相关页面？','Revoke and close related pages on this device?')))
            load({action:'revoke',rule:grant.rule})
        },'eg-danger'))
        rules.append(item)
      }
      pane.append(rules)
      if (!state.enabled) pane.append(element('p',t('设备密钥模式已关闭或密钥已过期，只能撤销已有授权。','Key mode is off or the key expired. Only revocation is available.')))
      else if (!state.extensions.length) pane.append(element('p',t('请先在「管理页面包」中导入并启用页面包，或在 DSH 中启用支持远程界面的插件，再刷新。','Import and enable a package in Manage packages or enable a Remote UI plugin in DSH, then reload.')))
      else editor()
    }
    function editor(old) {
      pane.querySelector('.eg-editor')?.remove()
      const form = element('section',null,'eg-editor')
      const select = element('select')
      select.setAttribute('aria-label',t('选择扩展','Choose extension'))
      state.extensions.forEach((ext,i)=>{
        const display = displayVersion(ext)
        const option = element('option',ext.name+' · '+display)
        option.title = ext.version
        option.value = i
        option.selected = !!old && old.extensionId === ext.extensionId && old.version === ext.version
        select.append(option)
      })
      select.disabled = !!old
      const fields = element('div')
      form.append(element('h3',old ? t('编辑授权','Edit grant') : t('新增授权','New grant')),select,fields)
      pane.append(form)
      function draw() {
        const ext = state.extensions[Number(select.value)]
        fields.replaceChildren(element('small',ext.extensionId))
        const methods = [], resources = []
        function check(box, id, note, checked, disabled) {
          const label = element('label',null,'eg-check')
          const input = element('input')
          input.type = 'checkbox'
          input.value = id
          input.checked = !!checked && !disabled
          input.disabled = disabled
          label.append(input,element('span',id),element('small',note))
          box.append(label)
          return input
        }
        if (ext.extensionId.startsWith('dshui:')) {
          if (ext.pageTitles) fields.append(element('small',t('全部页面 · ','All pages · ')+ext.pageTitles.join(' / ')))
          if (ext.skinName) fields.append(element('p',t('设备也可以获取配套皮肤「','The device can also download “')+
            ext.skinName+t('」，需在设备上确认应用。','”. Applying it requires confirmation on the device.')))
          fields.append(element('p',t('允许这台设备查看此版本的全部页面。保存后，在手机「自定义页面」刷新列表。','Allow all pages in this version. Save and reload Custom pages on the phone.')))
        } else fields.append(element('p',t('授权后可打开此版本的页面。仅勾选需要的方法和资源。','Allow this version’s page. Select only the methods and resources needed.')))
        for (const method of ext.methods) {
          const write = method.effect === 'write'
          const effect = write ? t('写入','Write') : t('读取','Read')
          const input = check(fields,method.id,[method.permission,effect].filter(Boolean).join(' · '),
            old?.methods?.[method.id] === method.effect, write && state.readOnly)
          methods.push({input,write})
        }
        const details = element('details')
        details.append(element('summary',t('上下文与资源','Context and resources')))
        details.open = !!old && (!!Object.keys(old.context).length || !!old.resources?.length)
        details.append(element('small',t('留空时不传递上下文。填写后仅在匹配时开放，并向扩展传递所填 ID。','Blank shares no context. Entered IDs must match and will be shared with the extension.')))
        function field(text, value) {
          const label = element('label',text)
          const input = element('input')
          input.type = 'text'
          input.value = value || ''
          input.maxLength = 128
          label.append(input)
          details.append(label)
          return input
        }
        const workspace = field(t('工作区 ID','Workspace ID'),old?.context.workspaceId)
        const session = field(t('会话 ID','Session ID'),old?.context.sessionId)
        for (const id of ext.resources) resources.push(check(details,id,t('资源','Resource'),old?.resources?.includes(id),false))
        const dynamic = ext.dynamicResources && field(t('其他资源 ID（逗号分隔）','Other resource IDs (comma-separated)'),
          old?.resources?.filter(id=>!ext.resources.includes(id)).join(', '))
        const footer = element('footer')
        if (old) footer.append(button(t('取消','Cancel'),()=>editor()))
        footer.append(button(t('保存授权','Save grant'),()=>{
          const selected = methods.filter(m=>m.input.checked)
          const confirmWrite = selected.some(m=>m.write)
          if (confirmWrite && !confirm(t('允许此设备执行已选写入方法？这些操作可能修改主机数据。','Allow selected writes? They may change host data.'))) return
          const context = {}
          if (workspace.value.trim()) context.workspaceId = workspace.value.trim()
          if (session.value.trim()) context.sessionId = session.value.trim()
          const ids = resources.filter(i=>i.checked).map(i=>i.value)
          if (dynamic) ids.push(...dynamic.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean))
          load({action:'save',rule:old?.rule,extensionId:ext.extensionId,version:ext.version,
            context,methods:selected.map(m=>m.input.value),resources:ids,confirmWrite})
        },'eg-primary'))
        fields.append(details,footer)
      }
      select.addEventListener('change',draw)
      draw()
      if (old) select.parentElement.scrollIntoView({block:'nearest'})
    }
    load()
  }
  const PACKAGE_MAX_BYTES = 512 * 1024
  async function readArchive(file) {
    if (!file || !/\.(dshui|dshpack)$/i.test(String(file.name || '')))
      throw { code: 'FILE_INVALID' }
    const suite = /\.dshpack$/i.test(file.name)
    const limit = suite ? 3*1024*1024 : PACKAGE_MAX_BYTES
    if (typeof file.size === 'number' && file.size > limit)
      throw { code: 'FILE_TOO_LARGE' }
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (bytes.length > limit) throw { code: 'FILE_TOO_LARGE' }
    if (suite !== (bytes[0] === 0x7b)) throw { code:'FILE_INVALID' }
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192))
    return btoa(binary)
  }
  function openPackages(t, request) {
    const dialog = element('dialog', null, 'eg eg-packages')
    const heading = t('自定义页面包','Custom page packages')
    dialog.setAttribute('aria-label', heading)
    const top = element('header'), pane = element('div', null, 'eg-pane')
    const status = element('div', null, 'eg-status')
    status.setAttribute('role', 'status')
    const title = element('div')
    title.append(element('h2', heading), element('small', t('本机页面与组合包','Host pages and bundles')))
    let state = null, pending = null, busy = false, inspectToken = 0
    const guide = window.DSHTheme?.authoringTools?.(t,'page',inspect)
    function setStatus(text, error) {
      status.textContent = text
      status.className = error ? 'eg-status eg-error' : 'eg-status'
    }
    const errors = {
      PACKAGE_INVALID: t('未通过检查。请在 Skill 目录运行 node scripts/dshui.mjs check 加上文件路径。','Invalid package. Run node scripts/dshui.mjs check with the file path in the unpacked skill.'),
      PACKAGE_CHANGED: t('包列表已变化，请刷新后重试。','Packages changed. Refresh before retrying.'),
      PACKAGE_CONFLICT: t('包 ID 冲突，无法写入。','Package ID conflict. Nothing was written.'),
      PACKAGE_LIMIT: t('包数量或体积超过限制。','Package count or size limit exceeded.'),
      PACKAGE_STORAGE: t('无法写入主机包存储，请检查磁盘空间与权限。','Could not write host package storage. Check disk space and permissions.')
    }
    function failText(data, response) {
      if (data && errors[data.code]) return errors[data.code]
      return response && (response.status === 401 || response.status === 403)
        ? t('操作被拒绝，请在本机管理页检查登录和设备权限。','Access denied. Check local sign-in and device permissions.')
        : t('操作失败，请确认本机网关和插件已更新并运行。','Check that the local gateway and plugin are updated and running.')
    }
    function packages() { return state && Array.isArray(state.packages) ? state.packages : [] }
    function sourceLabel(source) {
      if (source === 'static') return t('静态','Static')
      if (source === 'system') return t('系统（每三秒只读主机 CPU、内存与运行时间）','System (read-only host CPU, memory and uptime every 3 seconds)')
      if (source === 'feed') return t('插件数据（本机插件发布的公开 JSON 数据）','Plugin feed (public JSON published by a local plugin)')
      return source == null || source === '' ? '—' : String(source)
    }
    function clearImport() { pending = null; inspectToken++ }
    function describePackage(info,pkg) {
      if (pkg.titles?.length > 1) info.append(element('small',pkg.titles.length+t(' 页 · ',' pages · ')+pkg.titles.join(' / ')))
      if (pkg.skin) info.append(element('small',t('可选皮肤 · ','Optional skin · ')+pkg.skin.name+' · '+pkg.skin.id+
        t(' · 修订 ',' · Rev. ')+pkg.skin.revision+t('，授权设备可获取，需在设备上确认应用。',' · Devices with access can preview and apply it.')))
    }
    function refresh() {
      if (busy) return
      clearImport()
      render()
      return loadList()
    }
    async function loadList() {
      if (busy) return
      busy = true
      pane.inert = true
      setStatus(t('正在同步…','Syncing…'))
      try {
        const response = await request({ action: 'packages.list' })
        const data = await response.json().catch(() => ({}))
        if (!dialog.open) return
        if (!response.ok || !data.ok) {
          setStatus(failText(data, response), true)
          render()
          return
        }
        state = data
        render()
        setStatus('')
      } catch {
        if (!dialog.open) return
        setStatus(t('未确认结果，请刷新核对。','Result unknown. Reload to verify.'), true)
        render()
      } finally { busy = false; pane.inert = false }
    }
    async function write(body, success) {
      if (busy) return
      busy = true
      inspectToken++
      pane.inert = true
      setStatus(t('正在保存…','Saving…'))
      try {
        const response = await request(body)
        const data = await response.json().catch(() => ({}))
        if (!dialog.open) return
        if (!response.ok || !data.ok) {
          setStatus(failText(data, response), true)
          render()
          return
        }
        state = data
        pending = null
        render()
        setStatus(success)
      } catch {
        if (!dialog.open) return
        setStatus(t('未确认结果，请刷新核对。','Result unknown. Reload to verify.'), true)
        render()
      } finally { busy = false; pane.inert = false }
    }
    async function inspect(file) {
      if (!dialog.open || busy || !file) return
      if (/\.dshskin\.json$/i.test(file.name) || /\.zip$/i.test(file.name)) {
        ++inspectToken
        pending = null
        render()
        setStatus(/\.zip$/i.test(file.name)
          ? t('请解压 Skill 包，按 SKILL.md 生成 .dshui 或 .dshpack 后再导入。','Unzip the skill and follow SKILL.md to build a .dshui or .dshpack first.')
          : t('这是皮肤包，请到「外观与输入 → 皮肤 → 我的皮肤」导入。','Import skins under Appearance → Skins → My skins.'), true)
        return
      }
      pending = null
      const token = ++inspectToken
      render()
      let archive
      try { archive = await readArchive(file) } catch (error) {
        if (!dialog.open || token !== inspectToken) return
        setStatus(error && error.code === 'FILE_TOO_LARGE'
          ? t('页面包上限 512 KiB，组合包上限 3 MiB。','Limit of 512 KiB per page package or 3 MiB per bundle.')
          : t('请选择有效的 .dshui 或 .dshpack 文件。','Choose a valid .dshui or .dshpack file.'), true)
        render()
        return
      }
      if (!dialog.open || token !== inspectToken) return
      setStatus(t('正在检查包…','Inspecting package…'))
      try {
        const response = await request({ action: 'packages.inspect', archive })
        const data = await response.json().catch(() => ({}))
        if (!dialog.open || token !== inspectToken) return
        if (!response.ok || !data.ok) {
          setStatus(failText(data, response), true)
          render()
          return
        }
        const pkg = data.package || {}
        const existing = packages().find(row => row.extensionId === pkg.extensionId)
        if (existing && pkg.hash && existing.hash === pkg.hash) {
          pending = {archive,pkg,same:true}
          render()
          setStatus(existing.enabled
            ? t('相同文件已安装。请核对目标设备的扩展授权，再刷新页面列表。','Already installed. Check device access and reload the page list.')
            : t('相同文件已安装，当前已禁用。请先启用。','Already installed but disabled. Enable it first.'))
          return
        }
        pending = { archive, pkg }
        render()
        pane.scrollTop = 0
        setStatus(t('已检查，请确认导入。','Inspected. Confirm the import below.'))
      } catch {
        if (!dialog.open || token !== inspectToken) return
        setStatus(t('未确认结果，请刷新核对。','Result unknown. Reload to verify.'), true)
        render()
      }
    }
    function combination(item) {
      const row = element('div',null,'eg-combine')
      if (item.pkg.skin) {
        row.append(button(t('下载组合包','Download bundle'), () => {
          const bytes = Uint8Array.from(atob(item.archive),c=>c.charCodeAt(0))
          const url = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}))
          const link = element('a')
          link.download = item.pkg.extensionId.slice(6)+'.dshpack'
          link.href = url
          link.click()
          setTimeout(()=>URL.revokeObjectURL(url),30000)
        }))
        return row
      }
      row.append(button(t('添加配套皮肤','Add a skin'), () => {
        const input = element('input')
        input.type = 'file'
        input.accept = '.json,application/json'
        input.onchange = async () => {
          const file = input.files?.[0]
          if (!file || busy || pending !== item) return
          try {
            const {skin} = await window.DshSkinLibrary.inspect(file)
            if (!dialog.open || busy || pending !== item) return
            const text = JSON.stringify({schema:'dsh-pack',version:1,archive:item.archive,skin})
            await inspect(new File([text],'combined.dshpack'))
          } catch {
            if (pending === item) setStatus(t('请检查皮肤文件格式、图片和大小。','Check the skin format, artwork and file size.'),true)
          }
        }
        input.click()
      }),element('small',t('选择 .dshskin.json，检查后可直接下载组合包。','Choose a .dshskin.json to review and download the combined file.')))
      return row
    }
    function render() {
      pane.replaceChildren()
      pane.append(element('p',
        t('仅声明式，无脚本。导入或更新后需在设备「扩展授权」中允许对应版本；手机端请到「更多 → 自定义页面 → 刷新列表」后重新打开。',
          'Declarative only, no scripts. After importing or updating, allow the matching version in Extension access on the device; on mobile reopen it from More → Custom pages → Refresh list.'),
        'eg-hint'))
      const importer = element('section', null, 'eg-import')
      importer.append(element('h3', t('导入或更新','Import or update')))
      const input = element('input')
      input.type = 'file'
      input.accept = '.dshui,.dshpack'
      input.disabled = !state
      input.setAttribute('aria-label', t('选择 .dshui 或 .dshpack 文件','Choose a .dshui or .dshpack file'))
      input.addEventListener('change', () => {
        const file = input.files && input.files[0]
        return inspect(file)
      })
      importer.append(input, element('small', t('页面包 .dshui 最大 512 KiB，组合包 .dshpack 最大 3 MiB。','Up to 512 KiB for .dshui and 3 MiB for .dshpack.')))
      if (pending) {
        const item = pending, pkg = item.pkg || {}
        const replacing = packages().some(p => p && p.extensionId === pkg.extensionId)
        const preview = element('div', null, 'eg-preview')
        preview.append(element('h4', item.same ? t('已安装相同文件','Already installed') : replacing ? t('将替换同 ID 包','Replaces a package with the same ID') : t('待导入包','Package to import')))
        const info = element('div')
        info.append(element('strong', (pkg.name || '—') + ' · ' + (pkg.version || '—')),
          element('small', pkg.extensionId || '—'))
        const meta = element('div', null, 'eg-meta')
        meta.append(element('span', t('来源：','Source: ') + sourceLabel(pkg.source), 'eg-tag'))
        if (!item.same) meta.append(element('span', replacing ? t('将替换同 ID','Replaces same ID') : t('新包','New package'), 'eg-tag'))
        info.append(meta)
        describePackage(info,pkg)
        info.append(element('small', t('摘要：','SHA-256: ') + (pkg.hash || '—'), 'eg-hash'))
        if (!item.same) info.append(element('small', replacing
          ? t('将替换同 ID 的包并保留上一版。即使版本号相同，替换后也需重新授权。','Keeps one backup. Grant access again after replacement, even if the version number is unchanged.')
          : t('同 ID 未安装。','No package with this ID is installed.')))
        preview.append(info,combination(item))
        const actions = element('footer')
        actions.append(button(t('取消','Cancel'), () => {
          pending = null
          setStatus('')
          render()
          pane.querySelector('input[type=file]')?.focus()
        }))
        if (!item.same) actions.append(button(replacing ? t('确认替换','Replace package') : t('确认导入','Confirm install'), () => {
          if (busy || pending !== item) return
          if (!state) { setStatus(t('请先刷新列表。','Refresh the list first.'), true); return }
          return write({ action: 'packages.install', archive: item.archive, revision: state.revision },
            t('已导入。请在设备「扩展授权」中允许此版本，然后在手机上刷新列表并重新打开。',
              'Imported. Allow this version in Extension access, then refresh the list and reopen it on your phone.'))
        }, 'eg-primary'))
        if (!item.same && !packages().find(p => p.extensionId === pkg.extensionId)?.enabled && replacing) {
          info.append(element('small', t('当前包已禁用，替换后需手动启用。','The replacement will remain disabled until enabled.')))
        }
        preview.append(actions)
        importer.append(preview)
      }
      pane.append(importer)
      if (guide && !pending) pane.append(guide)
      const list = element('section', null, 'eg-list')
      const installed = packages()
      list.append(element('h3', t('已安装包','Installed packages') + '  ·  ' + installed.length))
      if (!installed.length) list.append(element('small', t('尚未导入页面包或组合包。','No page packages or bundles yet.')))
      for (const pkg of installed) {
        const row = element('div', null, 'eg-row eg-pkg'), info = element('div')
        info.append(element('strong', (pkg.name || '—') + ' · ' + (pkg.version || '—'), 'eg-pkg-name'),
          element('small', pkg.extensionId || '—'))
        const meta = element('div', null, 'eg-meta')
        meta.append(element('span', t('来源：','Source: ') + sourceLabel(pkg.source), 'eg-tag'))
        meta.append(element('span', pkg.enabled ? t('已启用','Enabled') : t('已禁用','Disabled'),
          pkg.enabled ? 'eg-tag eg-on' : 'eg-tag'))
        info.append(meta)
        describePackage(info,pkg)
        info.append(element('small', t('摘要：','SHA-256: ') + (pkg.hash || '—'), 'eg-hash'))
        if (pkg.previousVersion) info.append(element('small', t('可回滚至 ','Rollback to ') + pkg.previousVersion))
        row.append(info)
        const actions = element('div', null, 'eg-actions')
        actions.append(button(pkg.enabled ? t('禁用','Disable') : t('启用','Enable'), () => {
          if (busy || !state) return
          return write({ action: pkg.enabled ? 'packages.disable' : 'packages.enable',
            extensionId: pkg.extensionId, revision: state.revision },
            pkg.enabled ? t('已禁用。','Disabled.') : t('已启用。','Enabled.'))
        }))
        if (pkg.previousVersion) actions.append(button(t('回滚','Roll back'), () => {
          if (busy || !state) return
          if (confirm(t('回滚此包到上一版本？','Roll back this package to the previous version?')))
            return write({ action: 'packages.rollback', extensionId: pkg.extensionId, revision: state.revision },
              t('已回滚，请重新授权后刷新手机列表。','Rolled back. Grant access again and refresh the phone list.'))
        }))
        actions.append(button(t('卸载','Uninstall'), () => {
          if (busy || !state) return
          if (confirm(t('卸载此包？','Uninstall this package?')))
            return write({ action: 'packages.remove', extensionId: pkg.extensionId, revision: state.revision },
              t('已卸载。','Uninstalled.'))
        }, 'eg-danger'))
        row.append(actions)
        list.append(row)
      }
      pane.append(list)
    }
    top.append(title, button(t('刷新','Refresh'), () => refresh()), button(t('关闭','Close'), () => dialog.close()))
    dialog.append(top, status, pane)
    document.body.append(dialog)
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    dialog.showModal()
    render()
    loadList()
  }
  return {open, openPackages}
})()
