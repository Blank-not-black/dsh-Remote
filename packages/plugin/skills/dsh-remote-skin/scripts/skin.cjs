#!/usr/bin/env node
'use strict'
const { readFileSync, lstatSync, writeFileSync, mkdirSync } = require('node:fs')
const { join, dirname } = require('node:path')
const { parse, prefix, jpegPrefix, allSlots:slots, MAX_BYTES, wallStyle, isWall, isArt,
  shadows, states, pageWalls, variant } = require('./pack.cjs')

function read(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Expected a regular file of at most 2 MiB')
  return readFileSync(file)
}
// Decode only validated data URLs, to a new directory and fixed slot names.
function unpack(skin, output) {
  mkdirSync(output)
  for (const [key, data] of Object.entries(skin.images || {})) {
    const jpeg = data.startsWith(jpegPrefix)
    const filename = key + (jpeg ? '.jpg' : '.png')
    const bytes = Buffer.from(data.slice(jpeg ? jpegPrefix.length : prefix.length), 'base64')
    writeFileSync(join(output, filename), bytes, {flag:'wx'})
    skin.images[key] = filename
  }
  writeFileSync(join(output, 'source.json'), JSON.stringify(skin, null, 2) + '\n', {flag:'wx'})
}
function conversation(skin, img) {
  const {colors:c, typography:t = {}, components = {}} = skin
  const style = part => {
    const s = components[part] || {}
    return `background:${s.fill || (part === 'button' ? c.accent : c.panel)};color:${part === 'button' ? c.onAccent : c.text};border:1px solid ${s.line || 'transparent'};border-radius:${s.radius ?? skin.radius ?? 14}px;box-shadow:${shadows[s.shadow || 'none']}`
  }
  return `<section class="thread" style="background:${c.background};color:${c.text};font-size:${t.scale ?? 100}%;line-height:${(t.lineHeight ?? 162)/100};gap:${({compact:10,normal:16,relaxed:22})[t.density || 'normal']}px">
<strong>${skin.mode === 'light' ? '浅色' : '深色'} · 会话</strong>
<div style="${style('card')}">今天的计划</div>
<div style="${style('user')};justify-self:end">下一步做什么？</div>
<div style="${style('assistant')}">${img('avatar')} 先核对两套配色，再试试窄屏。</div>
<div style="${style('composer')}"><b style="${style('button')};float:right">发送</b>输入消息</div>
<div style="${style('nav')}">${img('chatActive')||img('chat')} 会话　文件　设备　更多</div></section>`
}
function preview(skin) {
  const {background, panel, text, muted, accent, onAccent} = skin.colors
  const name = skin.name.replaceAll('&', '&amp;')
  const img = slot => skin.images?.[slot] ? `<img class="${slot}" alt="" title="${slot}" src="${skin.images[slot]}">` : ''
  const wall = wallStyle(skin.wallpaper)
  const tabletWall = wallStyle(skin.images?.landscape && skin.landscapeLayout || skin.wallpaper)
  const icons = slots.filter(key => !isWall(key) && !isArt(key) && !['avatar','chat','files','devices','more'].includes(key)).map(img).join('')
  const motif = skin.motif || 'contour'
  const masks = require('../assets/motifs.json')
  const horizon = {score:'soundwave', route:'skyline', tide:'swell', contour:'swell'}[motif]
  const mask = key => key ? 'url("data:image/svg+xml;base64,' + masks[key] + '")' : 'none'
  const wide = skin.images?.landscape || skin.images?.wallpaper
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${name} · DSH Remote</title>
<style>
*{box-sizing:border-box}body{font:16px/1.6 system-ui;margin:0;background:${background};color:${text}}
${skin.images?.wallpaper ? `body::before{content:"";position:fixed;inset:0;z-index:-1;background:url("${skin.images.wallpaper}") ${wall.position} / ${wall.size} ${wall.repeat};opacity:${wall.opacity}}` : ''}
main{max-width:1100px;margin:auto;padding:32px 16px;overflow-wrap:anywhere}
article{max-width:430px;margin:auto}
.tablet{isolation:isolate;position:relative;overflow:hidden;display:grid;grid-template-columns:30% 1fr;min-height:340px;margin-top:16px;border:1px solid ${text}33;border-radius:${skin.radius ?? 14}px;background:${background}}
.tablet::before{content:"";position:absolute;inset:0;z-index:-1;${wide ? `background:url("${wide}") ${tabletWall.position} / ${tabletWall.size} ${tabletWall.repeat};opacity:${tabletWall.opacity}` : ''}}
aside,footer{position:relative;isolation:isolate;padding:20px 12px}
aside{background:${panel}df;border-right:1px solid ${text}24}
footer{display:grid;justify-items:center;align-content:center;gap:12px;padding-bottom:66px}
footer img{width:100%;max-width:230px;height:140px}
aside::after,footer::after{content:"";position:absolute;inset:auto 0 0;height:27%;z-index:-1;background:${accent};opacity:.32;mask:${mask(horizon)} center bottom / 100% 100% no-repeat}
aside::after{height:44%;mask:${mask(horizon && motif)} center bottom / 100% auto no-repeat}
${horizon ? '' : 'aside::after,footer::after{display:none}'}
@media(max-width:520px){.tablet{font-size:13px}aside,footer{padding-inline:8px}}
section,nav{background:${panel};border:1px solid ${text}28;border-radius:${skin.radius ?? 14}px;padding:16px;margin:18px 0}
p,small{color:${muted}}b{display:inline-block;color:${onAccent};background:${accent};border-radius:10px;padding:8px 16px}
h1{font-size:26px}nav{display:flex;justify-content:space-around}img{width:32px;height:32px;object-fit:contain;vertical-align:middle}
.portrait{float:right;width:36%;height:150px}nav img{display:block;margin:auto}
.icons{display:flex;gap:10px;flex-wrap:wrap}.icons img{width:24px;height:24px}
.thread{display:grid}.thread div{padding:10px 12px}.thread b{padding:2px 12px}
.wallshots img{width:66px;height:104px;object-fit:cover}
</style>
<main><article><small>DSH Remote · 离线配色与素材预览</small>
<header>${img('portrait')}<h1>${name}</h1><p>${skin.id} · 格式 v${skin.version} · 修订 ${skin.revision}</p><b>＋ 新会话</b></header>
${skin.version === 3 ? conversation(skin,img) + (skin.alternate ? conversation(variant(skin,skin.mode === 'light' ? 'dark' : 'light'),img) : '') +
  '<div>'+states.map((slot,i) => img(slot) ? img(slot)+['思考','执行','完成','错误'][i] : '').join(' ')+'</div>' +
  '<div class="wallshots">'+pageWalls.map(img).join('')+'</div>' : '<section>'+img('avatar')+' <strong>今天的计划</strong><p>先核对正文、辅助文字和主按钮的对比度。</p>这是一条示例回复。</section>'}
<nav><span>${img('chat')}会话</span><span>${img('files')}文件</span><span>${img('devices')||img('host')}设备</span><span>${img('more')}更多</span></nav>
${icons ? `<section class="icons">${icons}</section>` : ''}
<small>实际背景与控件以客户端导入预览为准。</small></article>
<h2>平板横屏</h2><div class="tablet"><aside>会话<p>${img('chat')} 今天的计划</p></aside><footer>
${(img('hero') || img('portrait') || img('avatar')).replace('class="portrait"', 'class="hero"')}
<strong>选择会话</strong><b>新建会话</b></footer></div></main></html>`
}

try {
  const [action, source, output, ...extra] = process.argv.slice(2)
  if (!source || extra.length || !(action === 'check' && !output || action === 'init' && (!output || output === 'v3') ||
      action === 'unpack' && output || action === 'pack' && output?.endsWith('.dshskin.json') || action === 'preview' && output?.endsWith('.html'))) {
    throw new Error('node skin.cjs init <new-dir> [v3] | check <file> | unpack <file> <new-dir> | pack <source.json> <out.dshskin.json> | preview <file> <out.html>')
  }
  const template = join(__dirname,output === 'v3' ? '../assets/harbor.dshskin.json' : '../assets/tide.dshskin.json')
  let text = new TextDecoder('utf-8', { fatal:true }).decode(read(action === 'init' ? template : source))
  if (action === 'pack') {
    const raw = JSON.parse(text)
    for (const slot of slots) {
      if (raw.images?.[slot] === slot + '.png') {
        raw.images[slot] = prefix + read(join(dirname(source), slot + '.png')).toString('base64')
      } else if (isWall(slot) && [slot + '.jpg',slot + '.jpeg'].includes(raw.images?.[slot])) {
        raw.images[slot] = jpegPrefix + read(join(dirname(source), raw.images[slot])).toString('base64')
      }
    }
    text = JSON.stringify(raw)
  }
  const skin = parse(text)
  if (action === 'init') unpack(skin, source)
  else if (action === 'unpack') unpack(skin, output)
  else if (output) writeFileSync(output, action === 'preview' ? preview(skin) : text, { flag:'wx' })
  console.log('OK', skin.id, 'format v' + skin.version, 'revision ' + skin.revision, skin.mode, Buffer.byteLength(text), '/', MAX_BYTES, 'bytes')
  if (action === 'check') {
    console.log('Tablet:', skin.motif || 'contour', '•', skin.images?.hero ? 'hero' : skin.images?.portrait ? 'portrait' : skin.images?.avatar ? 'avatar' : 'default')
    for (const [key, data] of Object.entries(skin.images || {})) console.log(key, data.length, 'bytes')
  }
} catch (error) {
  console.error('Skin:', error.message)
  process.exitCode = 1
}
