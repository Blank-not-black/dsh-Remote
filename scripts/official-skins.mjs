// Official examples are recipes, not a second copy of the artwork in every APK.
// Only the shipped catalogue resolves paths. Exports always embed the image data.
import { readFileSync, statSync } from 'node:fs'
import pack from '../public/skins/custom/pack.js'

const root = new URL('../public/', import.meta.url)
const css = readFileSync(new URL('theme-vars.css', root), 'utf8')
const penguin = { portrait:'mascot', avatar:'face', chat:'icon', files:'icon-dizzy', devices:'icon-smile',
  more:'icon-wink', badge:'icon-smile', idle:'icon-sleep' }
const band = { portrait:'stand', hero:'sticker-live', avatar:'face', chat:'icon-seifuku', files:'icon-live',
  devices:'face', more:'icon-reddress', badge:'icon-live', idle:'icon-reddress' }

function example(id, name, mode, motif, pattern, radius, images = {}, dir = id) {
  const block = css.split('html[data-theme="' + id + '"] {').slice(1).find(part => part.split('}')[0].includes('--dsr-bg:'))
  if (!block) throw new Error('Missing theme palette: ' + id)
  const token = key => block.split('}')[0].match(new RegExp('--dsr-' + key + ':\\s*(#[\\da-fA-F]{6});'))?.[1]
  const skin = {
    schema:'dsh-skin', version:2, id:'official-' + id, name, revision:2, mode, motif, pattern, radius,
    landscapeLayout:{ fit:'cover', opacity:12, x:75, y:100 },
    colors:{ background:token('bg'), panel:token('panel'), text:token('text'), muted:token('muted'),
      // The built-in uses a lighter pink on a white card. The portable
      // accent must also meet 4.5:1 directly against the pink background.
      accent:id === 'bocchi' ? '#BA0C50' : token('accent'), onAccent:token('on-accent') }
  }
  if (images.wallpaper) skin.wallpaper = { fit:'tile', opacity:12, tileSize:280 }
  pack.parse(JSON.stringify(skin))
  const files = { landscape:'tablet/' + id + '.png' }
  if (!statSync(new URL('skins/' + files.landscape, root)).isFile()) throw new Error(id + '/landscape')
  for (const [slot, stem] of Object.entries(images)) {
    const path = dir + '/' + stem + '.png'
    if (!pack.slots.includes(slot) || !statSync(new URL('skins/' + path, root)).isFile()) throw new Error(id + '/' + slot)
    files[slot] = path
  }
  return [id, { skin, files }]
}

export const official = Object.fromEntries([
  example('default','默认深空','dark','contour','none',14),
  example('dark','落日','dark','contour','none',14),
  example('light','易北爱乐厅','light','contour','none',14),
  example('neutral','草原孤塔','light','contour','none',14),
  example('mono','黑曜白','dark','contour','none',8),
  example('fish','蓝色大肥鱼','light','tide','none',18,{
    portrait:'mascot', wallpaper:'pattern', avatar:'face', chat:'icon', files:'icon-wink',
    devices:'icon-smile', more:'icon-star', badge:'icon-star', idle:'icon-sleep'
  }, 'blue-fish'),
  example('penguin','企鹅女管·白昼','light','route','grid',8,penguin),
  example('penguin-night','企鹅女管·极夜','dark','route','grid',8,penguin,'penguin'),
  example('penguin-logistics','企鹅物流','dark','route','dots',12,{portrait:'standing'}),
  example('bocchi','波奇酱','light','score','dots',16,{
    portrait:'stand', hero:'sticker-guitar', avatar:'face', chat:'icon-smile', files:'icon-wink',
    devices:'icon-star', more:'icon-blush', badge:'icon-smile', idle:'icon-blush'
  }),
  example('nijika','伊地知虹夏','light','score','dots',16,band),
  example('ryo','山田凉','light','score','dots',16,{ ...band, chat:'icon-reddress', files:'icon-seifuku', more:'icon-live' }),
  example('kita','喜多郁代','light','score','dots',16,band),
  example('miku','初音未来','light','score','dots',16,{portrait:'chibi'})
])

// The authoring template is also available as a fully illustrated mobile copy.
const harbor = pack.parse(readFileSync(new URL('../packages/plugin/skills/dsh-remote-skin/assets/harbor.dshskin.json', root),'utf8'))
official.fish.harbor = {
  skin: { ...harbor, id:'official-harbor', name:'蓝色大肥鱼 · 晴港', wallpaper:{fit:'tile',opacity:10,tileSize:260} },
  files: {
    portrait:'blue-fish/mascot.png', avatar:'blue-fish/face.png', homeWall:'blue-fish/pattern.png',
    chat:'blue-fish/icon.png', chatActive:'blue-fish/icon-star.png',
    thinking:'blue-fish/icon-sleep.png', working:'blue-fish/icon-wink.png',
    done:'blue-fish/icon-smile.png', error:'blue-fish/icon-blush.png'
  }
}
