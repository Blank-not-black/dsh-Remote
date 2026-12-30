'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { spawnSync } = require('node:child_process')
const root = path.join(__dirname, '..')
const skill = path.join(root, 'packages/plugin/skills/dsh-remote-skin')
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n','\n')
const example = JSON.parse(fs.readFileSync(path.join(skill, 'assets/tide.dshskin.json')))
const { parse, MAX_BYTES, prefix, jpegPrefix, slots, tabletSlots, motifs, wallStyle,
  allSlots, v3Slots, variant } = require('../public/skins/custom/pack.js')
const harbor = JSON.parse(fs.readFileSync(path.join(skill, 'assets/harbor.dshskin.json')))
const { isWebAsset } = require('../relay/basic-http.cjs')
const icon = fs.readFileSync(path.join(root,'public/skins/blue-fish/icon.png'))
const text = JSON.stringify
const newSkin = (extras = {}) => ({ ...example, ...extras })

test('profile package updates outlive module reloads and never overwrite unknown storage', async t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(),'skin-profile-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const {manageSkins} = await import('../packages/plugin/skin-packages.mjs')
  const id='custom:jade-tide'
  const list=()=>manageSkins(dir,{action:'list'})
  const update=(action,skin)=>manageSkins(dir,{action,id,revision:list().revision,text:text(skin)})
  const before = list().revision
  update('install',example)
  const {manageSkins:reloaded} = await import('../packages/plugin/skin-packages.mjs?restart')
  assert.equal(reloaded(dir,{action:'current'}).current,text(example))
  assert.throws(()=>manageSkins(dir,{action:'remove',id,revision:before}),{status:409})
  assert.throws(()=>update('install',newSkin({css:'*{}'})),{status:400})
  assert.throws(()=>update('install',newSkin({id:'wrong'})),{status:400})
  update('install',newSkin({revision:2}))
  assert.ok(list().rows[0].previous)
  assert.equal(update('rollback').current,text(example))
  update('deselect')
  assert.equal(manageSkins(dir,{action:'current'}).current,null)
  update('select')
  assert.equal(manageSkins(dir,{action:'current'}).current,text(example))
  update('remove')
  assert.deepEqual(list().rows,[])
  const target=path.join(dir,'skin-packages.json')
  fs.writeFileSync(target,'{"version":2}')
  assert.throws(list,{status:500})
  assert.equal(fs.readFileSync(target,'utf8'),'{"version":2}')
})

test('skin v1 rejects unknown capabilities, remote resources, unsafe colors and unreadable text', () => {
  assert.deepEqual(parse(text(example)), example)
  assert.throws(() => parse(' '.repeat(MAX_BYTES) + '{}'))
  assert.throws(() => parse('{"__proto__":{},"schema":"dsh-skin"}'))
  for (const patch of [{version:4}, {id:'../fish'}, {id:'custom:x'}, {name:'\u202eabc'}, {name:'<b>'},
    {css:'body{}'}, {script:''}, {revision:0}, {mode:'dark'}, {radius:25}, {pattern:'url()'},
    {images:{portrait:'https://example.invalid/a.png'}}, {images:{more:'data:image/svg+xml;base64,AAAA'}},
    {images:{chat:prefix+'AAAA'}}, {images:{avatar:prefix+'a")'}}, {images:{file:'icon.png'}}]) {
    assert.throws(() => parse(text(newSkin(patch))), undefined, text(patch))
  }
  for (const patch of [{text:'#FFFFFF'}, {panel:'#000000'}, {accent:example.colors.onAccent},
    {onAccent:example.colors.accent}, {muted:'var(--dsr-text)'}, {'safe-top':'#ff0000'}]) {
    assert.throws(() => parse(text(newSkin({colors:{...example.colors, ...patch}}))))
  }
  const bytes = Buffer.from(icon)
  bytes.writeUInt32BE(513,16)
  assert.throws(() => parse(text(newSkin({images:{avatar:prefix+bytes.toString('base64')}}))), /size/)
})

test('wallpaper and action icons are optional, bounded and never interpreted as CSS', () => {
  const data = prefix+icon.toString('base64')
  const images = {wallpaper:data, send:data, about:data, model:data, attachment:data}
  const wallpaper = {fit:'tile', tileSize:212, opacity:0, x:0, y:100}
  const skin = newSkin({wallpaper, images})
  assert.deepEqual(parse(text(skin)), skin)
  assert.deepEqual(wallStyle(wallpaper), {position:'0% 100%', size:'212px auto', repeat:'repeat', opacity:0})
  assert.equal(wallStyle().size, 'cover')
  for (const key of slots) {
    if (tabletSlots.includes(key)) assert.throws(() => parse(text(newSkin({images:{[key]:data}}))), /images/)
    else assert.doesNotThrow(() => parse(text(newSkin({images:{[key]:data}}))))
  }
  for (const value of [{fit:'url(bad)'},{x:101},{y:-1},{tileSize:513},{opacity:12.5},{opacity:'9'},{zIndex:1},null])
    assert.throws(() => parse(text(newSkin({wallpaper:value}))), /wallpaper/)
  for (const wallpaper of [jpegPrefix + icon.toString('base64'), 'file:///a.jpg', 'url(x)', 'data:image/svg+xml;base64,AAAA'])
    assert.throws(() => parse(text(newSkin({images:{wallpaper}}))), /wallpaper/)
  assert.throws(() => parse(text(newSkin({images:{confirm:data}}))), /images/)
  const bytes = Buffer.from(icon)
  bytes.writeUInt32BE(2561,16)
  assert.throws(() => parse(text(newSkin({images:{wallpaper:prefix+bytes.toString('base64')}}))), /size/)
})

test('JPEG frame bounds apply only to the wallpaper slot before browser decoding', () => {
  // Minimal frame and scan headers. Real decoding is checked by the browser picker.
  const frame = Buffer.from('ffd8ffc0000b080001000101011100ffda0008010100003f0011ffd9','hex')
  const photo = () => jpegPrefix + frame.toString('base64')
  const wall = () => parse(text(newSkin({images:{wallpaper:photo()}})))
  assert.equal(wall().images.wallpaper,photo())
  assert.equal(parse(text(newSkin({version:2,images:{landscape:photo()}}))).images.landscape, photo())
  assert.throws(() => parse(text(newSkin({version:2,images:{hero:photo()}}))), /hero/)
  assert.throws(() => parse(text(newSkin({images:{send:photo()}}))), /send/)
  frame[3]=0xc2
  assert.equal(wall().images.wallpaper,photo())
  frame.writeUInt16BE(2561,7)
  assert.throws(wall,/size/)
  frame.writeUInt16BE(0,4)
  assert.throws(wall,/wallpaper/)
})

test('v2 templates, tablet slots and fixed decoration choices stay portable', async () => {
  const data = prefix + fs.readFileSync(path.join(root,'public/skins/bocchi/grain.png')).toString('base64')
  assert.throws(() => parse(text(newSkin({version:2, images:Object.fromEntries(slots.map(slot => [slot,prefix + icon.toString('base64')]))}))), /2 MiB/)
  assert.throws(() => parse(text(newSkin({motif:'score'}))), /manifest/)
  assert.throws(() => parse(text(newSkin({landscapeLayout:{}}))), /manifest/)
  for(const layout of [{x:-1},{fit:'stretch'},{opacity:101},{url:'custom'}])
    assert.throws(()=>parse(text(newSkin({version:2,landscapeLayout:layout}))), /landscapeLayout/)
  for (const motif of motifs) {
    const skin = newSkin({version:2, motif, images:Object.fromEntries(slots.map(key => [key, data]))})
    assert.deepEqual(parse(text(skin)), skin)
  }
  for (const patch of [{motif:'url(file.png)'},{motif:1},{motif:'__proto__'},
    {images:{landscape:'../wallpaper.jpg'}},{images:{hero:'data:image/svg+xml;base64,AAAA'}},
    {images:{idle:'https://example.invalid/a.png'}},{images:{badge:prefix+'AAAA'}}]) {
    assert.throws(() => parse(text(newSkin({version:2,...patch}))))
  }
  const {official} = await import('../scripts/official-skins.mjs')
  const catalog = JSON.parse(read('public/skins/custom/official.json'))
  assert.deepEqual(catalog, official)
  assert.equal(read('public/skins/custom/official.json'), read('packages/plugin/public/skins/custom/official.json'))
  const {theme} = client()
  assert.deepEqual(Object.keys(catalog).sort(),Array.from(theme.VALID).sort())
  for (const [id, {skin, files}] of Object.entries({...catalog, harbor:catalog.fish.harbor})) {
    assert.equal(skin.id, 'official-' + id)
    if (id !== 'harbor') {
      assert.equal(files.landscape,'tablet/'+id+'.png')
      assert.equal(skin.landscapeLayout.fit,'cover')
    }
    assert.equal(parse(text(skin)).version, id === 'harbor' ? 3 : 2)
    for (const [slot, file] of Object.entries(files)) {
      assert.ok(allSlots.includes(slot))
      assert.match(file, /^[a-z0-9-]+\/[a-z0-9-]+\.png$/)
      assert.ok(isWebAsset({method:'GET', url:'/remote/skins/' + file}))
      assert.ok(fs.readFileSync(path.join(root,'public/skins',file)).subarray(0,8).equals(icon.subarray(0,8)))
    }
  }
})

test('v3 allows only bounded styles, readable palettes and paired active icons', () => {
  assert.deepEqual(parse(text(harbor)),harbor)
  const night = variant(harbor,'dark')
  assert.equal(night.mode,'dark')
  assert.deepEqual(night.colors,harbor.alternate.colors)
  assert.equal(variant(harbor,'light'),harbor)
  const image = prefix+icon.toString('base64')
  for (const slot of v3Slots) {
    const images = {[slot]:image}
    if (slot.endsWith('Active')) {
      assert.throws(()=>parse(text({...harbor,images})),/images\./)
      images[slot.slice(0,-6)] = image
    }
    assert.equal(parse(text({...harbor,images})).images[slot],image)
    assert.throws(()=>parse(text(newSkin({version:2,images}))),/images/)
  }
  for (const components of [{user:{radius:29}},{assistant:{radius:-1}},{nav:{shadow:'toString'}},
    {button:{fill:'#ffffff'}},{user:{fill:'#152D52'}},{composer:{line:'var(--ink)'}},
    {nav:{shadow:['none']}},{approve:{}},{card:{position:'absolute'}},null]) {
    assert.throws(()=>parse(text({...harbor,components})),/components/)
  }
  for (const patch of [{alternate:{colors:harbor.colors}},{alternate:{...harbor.alternate,images:{}}},
    {alternate:{...harbor.alternate,components:{card:{fill:'#ffffff'}}}},
    {character:{width:110}},{character:{opacity:41}},{character:{motion:'url(bad)'}},
    {character:{y:0.5}},{typography:{density:'hidden'}},{typography:{scale:89}},
    {typography:{lineHeight:191}},{typography:{font:'file:///font'}}]) {
    assert.throws(()=>parse(text({...harbor,...patch})))
  }
  for (const key of ['alternate','components','typography','character'])
    assert.throws(()=>parse(text(newSkin({version:2,[key]:harbor[key]}))),/manifest/)
})

test('portable agent instructions work alone and the ZIP contains only the shipped skill', () => {
  const {inflateRawSync} = require('node:zlib')
  const raw = read('public/skins/custom/skill.json')
  assert.equal(raw, read('packages/plugin/public/skins/custom/skill.json'))
  assert.ok(Buffer.byteLength(raw) <= 128 * 1024)
  const {prompt,zip} = JSON.parse(raw)
  const body = read('packages/plugin/skills/dsh-remote-skin/SKILL.md').replace(/^---\n[\s\S]*?\n---\n/,'').trim()
  assert.equal(prompt, body)
  assert.deepEqual(parse(prompt.split('```json\n')[1].split('\n```')[0]), example)
  const archive = Buffer.from(zip,'base64')
  const expected = new Set(['SKILL.md','agents/openai.yaml','assets/tide.dshskin.json','assets/harbor.dshskin.json','assets/official-light.dshskin.json','assets/motifs.json','scripts/pack.cjs','scripts/skin.cjs'])
  const total = expected.size
  let offset = 0
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const method = archive.readUInt16LE(offset+8)
    const size = archive.readUInt32LE(offset+18)
    const nameEnd = offset+30+archive.readUInt16LE(offset+26)
    const filename = archive.toString('utf8',offset+30,nameEnd)
    const start = nameEnd + archive.readUInt16LE(offset+28)
    const data = archive.subarray(start,start+size)
    assert.ok([0,8].includes(method))
    assert.ok(filename.startsWith('dsh-remote-skin/') && expected.delete(filename.slice('dsh-remote-skin/'.length)),filename)
    assert.equal((method ? inflateRawSync(data) : data).toString(),read('packages/plugin/skills/'+filename))
    offset = start+size
  }
  assert.equal(expected.size,0)
  assert.equal(archive.readUInt32LE(offset),0x02014b50)
  assert.equal(archive.readUInt16LE(archive.length-12),total)
})

test('skill and WebUI share one validator; offline pack, check and preview preserve image bytes', t => {
  const dir = fs.mkdtempSync(path.join(tmpdir(),'skin-cli-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const env = { ...process.env, HOME:dir, USERPROFILE:dir, DSH_HOME:dir, DSH_REMOTE_FS_ROOT:dir }
  for (const key of Object.keys(env)) if (/proxy|api[_-]?key|secret/i.test(key)) delete env[key]
  const run = (...args) => spawnSync(process.execPath,[path.join(skill,'scripts/skin.cjs'),...args],{cwd:dir,env,encoding:'utf8'})
  assert.equal(run('init','draft').status,0)
  assert.equal(run('init','v3-draft','v3').status,0)
  const sourceV3 = JSON.parse(fs.readFileSync(path.join(dir,'v3-draft/source.json')))
  assert.deepEqual(sourceV3,harbor)
  sourceV3.images = {working:'working.png',chatWall:'chatWall.png'}
  for (const file of Object.values(sourceV3.images)) fs.writeFileSync(path.join(dir,'v3-draft',file),icon)
  fs.writeFileSync(path.join(dir,'v3-draft/source.json'),text(sourceV3))
  assert.equal(run('pack','v3-draft/source.json','v3.dshskin.json').status,0)
  assert.equal(run('preview','v3.dshskin.json','v3.html').status,0)
  const previewV3 = fs.readFileSync(path.join(dir,'v3.html'),'utf8')
  for (const label of ['浅色 · 会话','深色 · 会话','working','chatWall','#213B61']) assert.ok(previewV3.includes(label))
  assert.equal(run('unpack','v3.dshskin.json','v3-out').status,0)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'v3-out/source.json'))),sourceV3)
  assert.notEqual(run('init','draft').status,0)
  assert.equal(run('pack','draft/source.json','draft.dshskin.json').status,0)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'draft.dshskin.json'),'utf8')),example)
  assert.equal(read('public/skins/custom/pack.js'),read('packages/plugin/skills/dsh-remote-skin/scripts/pack.cjs'))
  const images = {avatar:'avatar.png',wallpaper:'wallpaper.png',send:'send.png',devices:'devices.png'}
  fs.writeFileSync(path.join(dir,'source.json'), text(newSkin({images,wallpaper:{fit:'tile',tileSize:168}})))
  for (const file of Object.values(images)) fs.writeFileSync(path.join(dir,file),icon)
  const dest = 'a.dshskin.json'
  const packed = run('pack','source.json',dest)
  assert.equal(packed.status,0,packed.stderr)
  assert.notEqual(run('pack','source.json',dest).status,0,'no overwrite')
  const output = fs.readFileSync(path.join(dir,dest),'utf8')
  assert.equal(parse(output).images.avatar,prefix+icon.toString('base64'))
  assert.equal(run('check',dest).status,0)
  assert.equal(run('preview',dest,'a.html').status,0)
  const html = fs.readFileSync(path.join(dir,'a.html'),'utf8')
  assert.ok(html.includes(example.name) && html.includes(parse(output).images.avatar))
  assert.match(html, /168px auto repeat/)
  assert.match(html, /class="send"/)
  assert.equal(parse(output).images.devices,prefix+icon.toString('base64'))
  assert.match(html, /<nav>.*会话.*文件.*class="devices".*设备.*更多.*<\/nav>/)
  const source = newSkin({version:2,motif:'score',images:{...images,hero:'hero.png',badge:'badge.png',idle:'idle.png',landscape:'landscape.png'}})
  for (const file of Object.values(source.images)) fs.writeFileSync(path.join(dir,file),icon)
  fs.writeFileSync(path.join(dir,'tablet.json'),text(source))
  assert.equal(run('pack','tablet.json','tablet.dshskin.json').status,0)
  assert.equal(run('unpack','tablet.dshskin.json','editable').status,0)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'editable/source.json'))),source)
  assert.notEqual(run('unpack','tablet.dshskin.json','editable').status,0)
  assert.equal(run('pack','editable/source.json','roundtrip.dshskin.json').status,0)
  assert.deepEqual(fs.readFileSync(path.join(dir,'roundtrip.dshskin.json')),fs.readFileSync(path.join(dir,'tablet.dshskin.json')))
  assert.equal(run('preview','roundtrip.dshskin.json','tablet.html').status,0)
  const wide = fs.readFileSync(path.join(dir,'tablet.html'),'utf8')
  assert.match(wide,/格式 v2 · 修订 1/)
  assert.match(wide,/class="hero"/)
  assert.match(wide,/data:image\/svg\+xml;base64,/)
  assert.doesNotMatch(wide,/<script|https?:\/\//i)
  assert.equal(run('check',path.join(skill,'assets/official-light.dshskin.json')).status,0)
  const old = text(newSkin({images:{host:prefix+icon.toString('base64')}}))
  fs.writeFileSync(path.join(dir,'legacy.json'),old)
  assert.equal(run('preview','legacy.json','legacy.html').status,0)
  assert.match(fs.readFileSync(path.join(dir,'legacy.html'),'utf8'), /<nav>.*class="host".*设备.*<\/nav>/)
  assert.doesNotMatch(html, /<script|https?:\/\//i)
  assert.notEqual(run('check','source.json').status,0,'relative paths stay out of packages')
  fs.writeFileSync(path.join(dir,'source.json'),text(newSkin({images:{wallpaper:'../wallpaper.jpg'}})))
  assert.notEqual(run('pack','source.json','b.dshskin.json').status,0)
})

// Exercise IDB request order and transactional aborts without a browser dependency.
function client(data = new Map(), storage = new Map()) {
  const styles = new Map(), attrs = new Map()
  const window = { matchMedia:()=>({}), addEventListener(){}, dispatchEvent(){} }
  window.parent = window
  const document = { documentElement: {
    setAttribute:(k,v)=>attrs.set(k,v), removeAttribute:k=>attrs.delete(k),
    style:{setProperty:(k,v)=>styles.set(k,v),removeProperty:k=>styles.delete(k)}
  }, querySelector:()=>null }
  const indexedDB = {open() {
    const query = {result:{close(){}, transaction() {
      const next = new Map(data)
      let pending = 0, aborted = false
      const enqueue = fn => {
        const q = {}
        pending++
        queueMicrotask(()=>{
          if (aborted) return
          q.result = fn()
          q.onsuccess?.()
          if (!--pending && !aborted) {
            if (window.quota) return tx.abort()
            data.clear()
            for (const [key,value] of next) data.set(key,value)
            tx.oncomplete()
          }
        })
        return q
      }
      const tx = {abort(){aborted=true;tx.error=new Error('abort');tx.onabort()},
        objectStore:()=>({
          get:key=>enqueue(()=>next.get(key)),getAll:()=>enqueue(()=>[...next.values()]),
          count:()=>enqueue(()=>next.size),put:(row,key)=>enqueue(()=>next.set(key,row)),
          delete:key=>enqueue(()=>next.delete(key)),clear:()=>enqueue(()=>next.clear())
        })}
      return tx
    }}}
    queueMicrotask(()=>query.onsuccess())
    return query
  }}
  const localStorage = {getItem:key=>storage.get(key),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}
  const context = vm.createContext({ window, document, localStorage, indexedDB, TextEncoder, TextDecoder, atob,btoa,
    getComputedStyle:()=>({getPropertyValue:()=>''}), CustomEvent:class{} })
  for(const name of ['skins/custom/pack.js','skins/custom/library.js','theme.js']) vm.runInContext(read('public/'+name),context)
  return { window, styles, attrs, storage, data, api:window.DshSkinLibrary, theme:window.DSHTheme }
}

test('v3 follows the system without mutating the package or retaining state across sessions and themes',async()=>{
  const { api, attrs, styles, window, storage } = client()
  const image = prefix+icon.toString('base64')
  const skin = {...harbor,images:{thinking:image,working:image,done:image,error:image,homeWall:image}}
  window.matchMedia = () => ({matches:true})
  api.paint(skin)
  assert.equal(api.active,skin)
  assert.equal(api.active.mode,'light')
  assert.equal(attrs.get('data-theme'),'default')
  assert.equal(styles.get('--dsr-part-user-fill'),'#213B61')
  assert.equal(styles.get('--dsr-wall-opacity'),'0.32')
  api.session('a',{running:true})
  assert.equal(attrs.get('data-skin-state'),'thinking')
  api.session('a',null,{type:'tool/call'})
  api.session('a',{running:true})
  assert.equal(attrs.get('data-skin-state'),'working')
  window.matchMedia = () => ({matches:false})
  api.paint(api.active)
  assert.equal(attrs.get('data-theme'),'light')
  assert.equal(styles.get('--dsr-part-user-fill'),'#E1EFFF')
  for (const [kind,expected] of [['completed','done'],['error','error'],['aborted',undefined]]) {
    api.session('a',null,{type:'turn/end',data:{reason:{kind}}})
    assert.equal(attrs.get('data-skin-state'),expected)
  }
  api.session('a',{error:true})
  api.session('b',{running:false})
  assert.equal(attrs.has('data-skin-state'),false)
  api.remember(skin)
  assert.doesNotMatch(storage.get('dshSkinFirst'),/data:image/)
  api.paint(example)
  for(const key of ['version','parts','motion','state']) assert.equal(attrs.has('data-skin-'+key),false)
  assert.ok(![...styles.keys()].some(key=>/^--dsr-(part|chat|art|wall)-/.test(key)))
})

test('switching to a plain skin removes all wallpaper, visibility and icon overrides',async()=>{
  const { api, styles, attrs, storage } = client()
  const data = prefix+icon.toString('base64')
  const skin = newSkin({images:{wallpaper:data,send:data,notify:data},wallpaper:{opacity:68,fit:'contain'}})
  api.paint(skin)
  api.remember(skin)
  assert.equal(styles.get('--dsr-wall-opacity'),'0.68')
  assert.equal(styles.get('--dsr-wall-size'),'contain')
  assert.equal(styles.get('--dsr-original-notify'),'hidden')
  assert.match(styles.get('--dsr-skin-send'),/^url\("data:image\/png/)
  assert.doesNotMatch(storage.get('dshSkinFirst'), /data:image/)
  api.paint(newSkin({version:2,motif:'route',images:{landscape:data,hero:data,badge:data,idle:data}}))
  assert.equal(attrs.get('data-skin-motif'),'route')
  assert.equal(styles.get('--dsr-wall-opacity'),'0.32')
  assert.ok(styles.has('--dsr-skin-hero'))
  api.paint(newSkin({version:2,images:{landscape:data,wallpaper:data},wallpaper:{opacity:72},landscapeLayout:{opacity:9,y:95}}))
  assert.equal(styles.get('--dsr-wall-opacity'),'0.72')
  assert.equal(styles.get('--dsr-landscape-opacity'),'0.09')
  assert.equal(styles.get('--dsr-landscape-position'),'50% 95%')
  api.paint(example)
  assert.equal(attrs.get('data-skin-motif'),'contour')
  assert.equal(attrs.get('data-skin-images'),'')
  api.paint(null)
  assert.equal(attrs.has('data-skin-motif'),false)
  assert.ok(![...styles.keys()].some(key => /^--dsr-(wall|skin|original)-/.test(key)))
})

test('skin store atomically replaces one ID, checks stale edits, rolls back and caps installations',async()=>{
  const {api,window,data}=client()
  const id=api.key(example), first=text(example), next=text(newSkin({revision:2}))
  await api.change(id,undefined,'install',first)
  await api.change(id,first,'install',next)
  await api.change(id,next,'install',next)
  await assert.rejects(api.change(id,first,'remove'),/changed/)
  await assert.rejects(api.change(id,next,'install','{}'))
  assert.equal((await api.read(id)).revision,2)
  window.quota=true
  await assert.rejects(api.change(id,next,'rollback'))
  window.quota=false
  assert.equal((await api.read(id)).revision,2)
  await api.change(id,next,'rollback')
  assert.equal((await api.read(id)).revision,1)
  for(let n=1;n<=11;n++)await api.change('custom:s'+n,undefined,'install',text(newSkin({id:'s'+n})))
  await assert.rejects(api.change('custom:s12',undefined,'install',text(newSkin({id:'s12'}))),/limit/)
  assert.equal((await api.list()).rows.length,12)
  await api.change(id,first,'remove')
  assert.equal(await api.read(id),undefined)
  await api.clear()
  assert.equal(data.size,0)
})

test('all entry points restore a validated first palette; delayed reads never undo a newer choice',async()=>{
  for (const name of ['pack.js','library.js','skin.css','skill.json','official.json']) {
    for (const base of ['/','/remote/']) {
      assert.ok(isWebAsset({method:'GET',url:base+'skins/custom/'+name+'?dsr-build=fixture'}))
    }
  }
  for (const file of ['index','admin','plugin','desktop/desktop']) {
    const html=read('public/'+file+'.html')
    const order=['dshTheme','skins/custom/pack.js','skins/custom/library.js','theme.js'].map(s=>html.indexOf(s))
    assert.ok(order.every((n,i)=>n>=0 && (!i || n>order[i-1])),file)
    assert.ok(html.includes('skins/custom/skin.css'))
  }
  const {data,storage,api}=client()
  const skin=newSkin({id:'fish', images:{avatar:prefix+icon.toString('base64')}})
  const id=api.key(skin)
  await api.change(id,undefined,'install',text(skin))
  storage.set('dshTheme',id)
  api.remember(skin)
  assert.doesNotMatch(storage.get('dshSkinFirst'),/data:image/)
  const a=client(data,storage)
  assert.equal(a.styles.get('--dsr-bg'),skin.colors.background)
  assert.equal(a.attrs.get('data-theme'),'light')
  await new Promise(setImmediate)
  assert.equal(a.theme.get(),'custom:fish')
  assert.ok(a.styles.has('--dsr-skin-avatar'))
  a.theme.applyCurrent()
  a.theme.set('mono')
  await new Promise(setImmediate)
  assert.equal(a.theme.get(),'mono')
  assert.equal(a.styles.size,0)
  assert.equal(a.attrs.has('data-custom-skin'),false)
  storage.set('dshTheme',id)
  storage.set('dshSkinFirst','{}')
  data.get(id).current='{"version":99}'
  const b=client(data,storage)
  await new Promise(setImmediate)
  assert.equal(b.attrs.get('data-theme'),'fish')
  assert.equal(storage.get('dshTheme'),id,'do not erase an unsupported selection')
  assert.equal((await b.api.list()).rows[0].invalid,true)
})
