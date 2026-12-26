#!/usr/bin/env node
'use strict'
const { readFileSync, lstatSync, writeFileSync } = require('node:fs')
const { join, dirname } = require('node:path')
const { parse, prefix, jpegPrefix, slots, MAX_BYTES, wallStyle } = require('./pack.cjs')

function read(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Expected a regular file of at most 2 MiB')
  return readFileSync(file)
}
function preview(skin) {
  const {background, panel, text, muted, accent, onAccent} = skin.colors
  const name = skin.name.replaceAll('&', '&amp;')
  const img = slot => skin.images?.[slot] ? `<img class="${slot}" alt="" title="${slot}" src="${skin.images[slot]}">` : ''
  const wall = wallStyle(skin.wallpaper)
  const icons = slots.filter(key => !['wallpaper','portrait','avatar','chat','files','devices','more'].includes(key)).map(img).join('')
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} · DSH Remote</title>
<style>
*{box-sizing:border-box}body{font:16px/1.6 system-ui;margin:0;background:${background};color:${text}}
${skin.images?.wallpaper ? `body::before{content:"";position:fixed;inset:0;z-index:-1;background:url("${skin.images.wallpaper}") ${wall.position} / ${wall.size} ${wall.repeat};opacity:${wall.opacity}}` : ''}
main{max-width:430px;margin:auto;padding:32px 16px;overflow-wrap:anywhere}
section,nav{background:${panel};border:1px solid ${text}28;border-radius:${skin.radius ?? 14}px;padding:16px;margin:18px 0}
p,small{color:${muted}}b{display:inline-block;color:${onAccent};background:${accent};border-radius:10px;padding:8px 16px}
h1{font-size:26px}nav{display:flex;justify-content:space-around}img{width:32px;height:32px;object-fit:contain;vertical-align:middle}
.portrait{float:right;width:36%;height:150px}nav img{display:block;margin:auto}
.icons{display:flex;gap:10px;flex-wrap:wrap}.icons img{width:24px;height:24px}
</style>
<main><small>DSH Remote · 离线配色与素材预览</small>
<header>${img('portrait')}<h1>${name}</h1><p>${skin.id} · v${skin.revision}</p><b>＋ 新会话</b></header>
<section>${img('avatar')} <strong>今天的计划</strong><p>先核对正文、辅助文字和主按钮的对比度。</p>这是一条示例回复。</section>
<nav><span>${img('chat')}会话</span><span>${img('files')}文件</span><span>${img('devices')||img('host')}设备</span><span>${img('more')}更多</span></nav>
${icons ? `<section class="icons">${icons}</section>` : ''}
<small>实际背景与控件以客户端导入预览为准。</small></main></html>`
}

try {
  const [action, source, output, ...extra] = process.argv.slice(2)
  if (!source || extra.length || !(action === 'check' && !output ||
      action === 'pack' && output?.endsWith('.dshskin.json') || action === 'preview' && output?.endsWith('.html'))) {
    throw new Error('node skin.cjs check <file> | pack <source.json> <out.dshskin.json> | preview <file> <out.html>')
  }
  let text = new TextDecoder('utf-8', { fatal:true }).decode(read(source))
  if (action === 'pack') {
    const raw = JSON.parse(text)
    for (const slot of slots) {
      if (raw.images?.[slot] === slot + '.png') {
        raw.images[slot] = prefix + read(join(dirname(source), slot + '.png')).toString('base64')
      } else if (slot === 'wallpaper' && ['wallpaper.jpg','wallpaper.jpeg'].includes(raw.images?.wallpaper)) {
        raw.images.wallpaper = jpegPrefix + read(join(dirname(source), raw.images.wallpaper)).toString('base64')
      }
    }
    text = JSON.stringify(raw)
  }
  const skin = parse(text)
  if (output) writeFileSync(output, action === 'preview' ? preview(skin) : text, { flag:'wx' })
  console.log('OK', skin.id, 'v' + skin.revision, skin.mode, Buffer.byteLength(text), 'bytes')
} catch (error) {
  console.error('Skin:', error.message)
  process.exitCode = 1
}
