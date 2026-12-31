'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
const official = read('harmonyos-next/AppScope/resources/base/media/remote_icon.svg')
const client = read('packages/plugin/client.js')

test('网页与插件入口直接使用鸿蒙应用图标原件', () => {
  for (const file of ['icon.svg', 'plugin-icon.svg']) assert.equal(read('public/' + file), official)
  for (const [file, href] of [['index.html', 'icon.svg'], ['plugin.html', 'icon.svg'],
    ['admin.html', '../icon.svg'], ['desktop/desktop.html', '../icon.svg']]) {
    const page = read('public/' + file)
    assert.ok(page.includes('rel="icon" href="' + href + '"'), file)
    if (file === 'index.html' || file === 'desktop/desktop.html') {
      assert.ok(page.includes('class="remote-app-icon" src="' + href + '"'), file)
    }
  }
  assert.deepEqual(fs.readFileSync(path.join(__dirname, '../relay/afdian/icon.png')),
    fs.readFileSync(path.join(__dirname, '../android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png')))
  assert.ok(JSON.parse(read('public/manifest.webmanifest')).icons.some(icon => icon.src === 'icon.svg'))
})

test('随插件分发的两个 SVG 与官方图标一致', () => {
  for (const file of ['icon.svg', 'plugin-icon.svg']) assert.equal(read('packages/plugin/public/' + file), official)
})

function sidebarIcon(entry, primitives) {
  let plugin, render
  const React = { createElement: (tag, props, ...children) => ({ tag, props, children }) }
  const load = module => { plugin = module.factory(name => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-store') return { defineStore: d => d }
    if (primitives && name === '@deepseek-ai/dsh-client-ui-primitives') return { MenuItemButton: 'menu-item' }
    throw Error('unavailable')
  }) }
  vm.runInNewContext(client, { window: { __ModuleLoader__: { load } }, location: { protocol: 'dsh-app:' } })
  plugin.apply({ effect: fn => fn(), slots: {
    inject: (name, register) => name === entry && register(),
    register(options, component) { render = component },
  } })
  const button = render({ useStore: () => false, useMore: () => false })
  const icon = button.props.icon || button.children[0]
  return icon.tag(icon.props)
}

test('更多菜单、新旧侧栏均以独立图片加载同一随包资源，主题和多实例不会改写渐变', () => {
  assert.doesNotMatch(client, /ICON_PALETTES|usePluginTheme|dsh-remote-theme/)
  for (const icon of [sidebarIcon('sidebar.panellist.actions', true), sidebarIcon('sidebar.panellist.actions', false),
    sidebarIcon('sidebar.footer.action', false)]) {
    assert.equal(icon.tag, 'img')
    assert.equal(icon.props.src, '/remote/plugin-icon.svg')
    assert.equal(icon.props.alt, '')
    assert.equal(icon.props['aria-hidden'], true)
    assert.equal(icon.props.style.width, 16)
    assert.equal(icon.props.style.height, 16)
    assert.equal(icon.props.style.flexShrink, 0)
  }
})
