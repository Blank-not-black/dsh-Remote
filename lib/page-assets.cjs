'use strict'

// Group only known adjacent assets. Keep one definition for APK preparation
// and for the single-file gateway embedded by scripts/embed-page-assets.mjs.
function pageAssetGroups(staticBuildId) {
  const pageGroups = new Map()
  function pageGroup(id, ext, names) {
    const files = names.split(' ').map(name => name + '.' + ext)
    const tags = files.map(file => {
      const url = file + '?dsr-build=' + staticBuildId
      return ext === 'js' ? '<script src="' + url + '"></script>' : '<link rel="stylesheet" href="' + url + '">'
    })
    const patterns = ['', '../'].map(prefix => {
      const sequence = tags.map((tag, i) => tag.replace(files[i], prefix + files[i]))
      const pattern = new RegExp(sequence.map(tag => tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'))
      return { pattern, replacement: sequence[0].replace(staticBuildId, staticBuildId + '&amp;dsr-pack=' + id) }
    })
    pageGroups.set(id, { files, ext, patterns })
  }
  if (staticBuildId) {
    const tools = 'remote-extensions extensions insights workflow relay-settings subagents'
    pageGroup('mobile', 'css', 'styles slash-suggestions genui plugin-center skills doctor device-hub ' + tools)
    pageGroup('tools', 'css', 'slash-suggestions plugin-center skills doctor ' + tools)
    pageGroup('themes', 'css', 'blue-fish penguin bocchi kessoku nijika ryo kita penguin-logistics miku'
      .split(' ').map(name => 'skins/' + name + '/skin').join(' '))
    pageGroup('picker', 'css', 'theme-picker host-state')
    pageGroup('editor', 'css', 'composer-tools session-search session-management plan-review turn-diff bc-integration')
    pageGroup('custom', 'js', 'skins/custom/pack skins/custom/library')
    pageGroup('transport', 'js', 'e2ee-config relay-autopair e2ee-transport')
    pageGroup('chat', 'js', 'genui chat-files')
    pageGroup('plugins', 'js', 'plugin-center skills insights teams task-board remote-extensions extensions')
    pageGroup('history', 'js', 'doctor history session-cache')
    pageGroup('events', 'js', 'cua activity reasoning-translation turn-results image-cache chat-copy image-preview link-check network operations')
    pageGroup('desktop-actions', 'js', 'host-queue host-schedule workflow sponsor-entry e2ee-config')
    pageGroup('actions', 'js', 'workflow sponsor-entry')
    pageGroup('controls', 'js', 'relay-devices account-tree relay-settings subagents session-presets permission-presets approval-records approval-summary doctor-entry')
    pageGroup('queue', 'js', 'slash-suggestions host-queue host-schedule')
    pageGroup('compose', 'js', 'composer-tools session-search session-management plan-review turn-diff')
  }
  return pageGroups
}
function combinePageGroup(group, sources) {
  // Keep each file's strict-mode directive local. Global declarations,
  // deferred scripts, modules and scripts using currentScript stay separate.
  return group.ext === 'js'
    ? sources.map(source => ';(function(){\n' + source + '\n}).call(window);').join('\n')
    : groupedStyles(group.files, sources)
}
function groupedStyles(files, sources) {
  const path = require('node:path')
  // Shipped skins use relative image paths. Preserve the URL resolved by
  // each original sheet, including installations under a relay path prefix.
  const base = path.posix.dirname(files[0])
  return sources.map((css, i) => {
    const dir = path.posix.dirname(files[i])
    if (dir === base) return css
    return css.replace(/url\((["']?)([\w./-]+)\1\)/g, (_, quote, file) =>
      'url("' + path.posix.relative(base, path.posix.join(dir, file)) + '")')
  }).join('\n')
}

module.exports = { pageAssetGroups, combinePageGroup }
