import type { CustomColors, CustomTheme } from '@kit.ArkUI';

export const PALETTE_KEY = 'dsh_remote_palette';

export interface Skin {
  id: string;
  label: string;
  dark: boolean;
  canvas: string;
  surface: string;
  ink: string;
  muted: string;
  accent: string;
  onAccent: string;
  accentText: string;
  art?: string;
}

export const SKINS: Skin[] = [
  { id: 'default', label: '默认深空', dark: true, canvas: '#0D1117', surface: '#161B22', ink: '#F0F6FC',
    muted: '#A7B0BC', accent: '#58A6FF', onAccent: '#07111F', accentText: '#79C0FF' },
  { id: 'dark', label: '落日', dark: true, canvas: '#161316', surface: '#251D1D', ink: '#FFF4E6',
    muted: '#D2BEB0', accent: '#FFB86B', onAccent: '#1A120B', accentText: '#FFD08A' },
  { id: 'light', label: '易北爱乐厅', dark: false, canvas: '#F5F7F8', surface: '#FFFFFF', ink: '#182126',
    muted: '#52616A', accent: '#176B87', onAccent: '#FFFFFF', accentText: '#0F5268' },
  { id: 'neutral', label: '草原孤塔', dark: false, canvas: '#EEF1E8', surface: '#FAFBF6', ink: '#1F281C',
    muted: '#4E5D49', accent: '#47643C', onAccent: '#F5F1E3', accentText: '#36502E' },
  { id: 'mono', label: '黑曜白', dark: true, canvas: '#050505', surface: '#111111', ink: '#F5F5F5',
    muted: '#A3A3A3', accent: '#F5F5F5', onAccent: '#050505', accentText: '#FFFFFF' },
  { id: 'fish', label: '蓝色大肥鱼', dark: false, canvas: '#EAF6FF', surface: '#FFFFFF', ink: '#17284F',
    muted: '#465F86', accent: '#2F52D0', onAccent: '#FFFFFF', accentText: '#2440B0', art: 'fish.png' },
  { id: 'penguin-logistics', label: '企鹅物流', dark: true, canvas: '#12161B', surface: '#1D252E', ink: '#F5F1EB',
    muted: '#B6C3D5', accent: '#E9B66F', onAccent: '#1C130A', accentText: '#F5C78B', art: 'penguin-logistics.png' },
  { id: 'penguin', label: '企鹅女管 · 白昼', dark: false, canvas: '#EDF3FA', surface: '#FFFFFF', ink: '#16212D',
    muted: '#52657B', accent: '#2B6CB0', onAccent: '#FFFFFF', accentText: '#1F5187', art: 'penguin.png' },
  { id: 'penguin-night', label: '企鹅女管 · 极夜', dark: true, canvas: '#10151B', surface: '#1A222C', ink: '#EAF1F8',
    muted: '#A3B2C2', accent: '#F2C230', onAccent: '#1A1F26', accentText: '#FFD75E', art: 'penguin.png' },
  { id: 'bocchi', label: '波奇酱', dark: false, canvas: '#FFD9E8', surface: '#FFFFFF', ink: '#292638',
    muted: '#70596A', accent: '#D0105A', onAccent: '#FFFFFF', accentText: '#A80C45', art: 'bocchi.png' },
  { id: 'nijika', label: '伊地知虹夏', dark: false, canvas: '#FFF3D5', surface: '#FFFFFF', ink: '#332C23',
    muted: '#6F6048', accent: '#94600C', onAccent: '#FFFFFF', accentText: '#744805', art: 'nijika.png' },
  { id: 'ryo', label: '山田凉', dark: false, canvas: '#E9F1FA', surface: '#FFFFFF', ink: '#243142',
    muted: '#566A80', accent: '#315D91', onAccent: '#FFFFFF', accentText: '#24486F', art: 'ryo.png' },
  { id: 'kita', label: '喜多郁代', dark: false, canvas: '#FFE9E5', surface: '#FFFFFF', ink: '#38292A',
    muted: '#75585B', accent: '#B6373C', onAccent: '#FFFFFF', accentText: '#92292F', art: 'kita.png' },
  { id: 'miku', label: '初音未来', dark: false, canvas: '#F3FFFC', surface: '#FFFFFF', ink: '#173B3B',
    muted: '#526D69', accent: '#126D69', onAccent: '#FFFFFF', accentText: '#155753', art: 'miku.png' },
];

export function findSkin(id: string): Skin | undefined {
  return SKINS.find(skin => skin.id === id);
}

// 皮肤偏好只认已登记的 id：空、未知、超长一律回退默认皮肤。
// 纯函数、无 kit 依赖，便于在 Node 中擦除类型后直接验证。
export function validPalette(id: string): string {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && findSkin(id) !== undefined ? id : 'default';
}

export interface SkinFinish {
  id: string;
  wash: string;
  paper: string;
  line: string;
  radius: number;
  wallpaper?: string;
  lineArt?: string;
  nav?: string[];
  industrial?: boolean;
}

const FINISHES: SkinFinish[] = [
  { id: 'default', wash: '#16253A', paper: '#0D1117', line: '#29394E', radius: 14 },
  { id: 'dark', wash: '#382420', paper: '#161316', line: '#513630', radius: 16 },
  { id: 'light', wash: '#EAF5F7', paper: '#F5F7F8', line: '#CEDFE5', radius: 16 },
  { id: 'neutral', wash: '#DCE7D3', paper: '#EEF1E8', line: '#D3DECC', radius: 16 },
  { id: 'mono', wash: '#202020', paper: '#050505', line: '#393939', radius: 9 },
  { id: 'fish', wash: '#DDEFFF', paper: '#F5FBFF', line: '#CEDFEF', radius: 18,
    wallpaper: 'fish-portrait.png', lineArt: 'fish-pattern.png',
    nav: ['fish-chat.png', 'fish-files.png', 'fish-more.png'] },
  { id: 'penguin-logistics', wash: '#293641', paper: '#12161B', line: '#3D5361', radius: 6,
    industrial: true, wallpaper: 'penguin-logistics.png', nav: ['logistics-chat.svg', 'logistics-files.svg', 'logistics-more.svg'] },
  { id: 'penguin', wash: '#E0ECF7', paper: '#EDF3FA', line: '#C7DBEC', radius: 6,
    industrial: true, lineArt: 'penguin-blueprint.svg', nav: ['penguin-chat.png', 'penguin-files.png', 'penguin-more.png'] },
  { id: 'penguin-night', wash: '#273442', paper: '#10151B', line: '#37434F', radius: 6,
    industrial: true, lineArt: 'penguin-blueprint.svg', nav: ['penguin-chat.png', 'penguin-files.png', 'penguin-more.png'] },
  { id: 'bocchi', wash: '#F4D9E5', paper: '#FFF8FB', line: '#EBD9E1', radius: 16, wallpaper: 'bocchi-portrait.png',
    nav: ['bocchi-chat.png', 'bocchi-files.png', 'bocchi-more.png'] },
  { id: 'nijika', wash: '#F7E4B5', paper: '#FFFBF1', line: '#E9D8AE', radius: 16, wallpaper: 'nijika-portrait.png',
    nav: ['nijika-chat.png', 'nijika-files.png', 'nijika-more.png'] },
  { id: 'ryo', wash: '#D9E6F4', paper: '#F6FAFF', line: '#CDDBEC', radius: 16, wallpaper: 'ryo-portrait.png',
    nav: ['ryo-chat.png', 'ryo-files.png', 'ryo-more.png'] },
  { id: 'kita', wash: '#F8DACF', paper: '#FFF8F4', line: '#EDD1C8', radius: 16, wallpaper: 'kita-portrait.png',
    nav: ['kita-chat.png', 'kita-files.png', 'kita-more.png'] },
  { id: 'miku', wash: '#C9F6E9', paper: '#F3FFFC', line: '#BBDDD8', radius: 16, wallpaper: 'miku.png' },
];

export function skinFinish(id: string): SkinFinish | undefined {
  return FINISHES.find(finish => finish.id === id);
}

interface Palette {
  canvas: ResourceColor;
  surface: ResourceColor;
  ink: ResourceColor;
  muted: ResourceColor;
  accent: ResourceColor;
  accentText: ResourceColor;
  onAccent: ResourceColor;
  bubble: ResourceColor;
  card: ResourceColor;
  article: ResourceColor;
  glass: ResourceColor;
  navGlass: ResourceColor;
  navInk: ResourceColor;
  navAccent: ResourceColor;
  navSelection: ResourceColor;
  line: ResourceColor;
}

function nativePalette(): Palette {
  return { canvas: $r('app.color.canvas'), surface: $r('app.color.surface'), ink: $r('app.color.ink'),
    muted: $r('app.color.muted'), accent: $r('app.color.accent'), accentText: $r('app.color.accent'),
    onAccent: '#FFFFFF', bubble: $r('app.color.bubble'), card: $r('app.color.surface'),
    article: '#00000000', glass: $r('app.color.surface'), navGlass: $r('app.color.surface'),
    navInk: $r('app.color.muted'), navAccent: $r('app.color.accent'), navSelection: $r('app.color.bubble'),
    line: $r('app.color.bubble') };
}

// 原生回退只在真机上按需构造，避免模块加载阶段访问 $r（Node 测试可直接加载本文件）。
let native: Palette | undefined = undefined;

function nativeFallback(): Palette {
  if (!native) native = nativePalette();
  return native;
}

const PALETTES = new Map<string, Palette>();
for (const skin of SKINS) {
  const finish = skinFinish(skin.id);
  const endfield = skin.id === 'penguin' || skin.id === 'penguin-night';
  PALETTES.set(skin.id, { canvas: skin.canvas, surface: skin.surface, ink: skin.ink, muted: skin.muted,
    accent: skin.accent, accentText: skin.accentText, onAccent: skin.onAccent, bubble: '#26' + skin.accent.slice(1),
    card: '#E8' + skin.surface.slice(1), article: '#EB' + skin.surface.slice(1), glass: '#DA' + skin.surface.slice(1),
    navGlass: endfield ? '#ED24292E' : '#E6' + skin.surface.slice(1),
    navInk: endfield ? '#C8CDD2' : skin.muted, navAccent: endfield ? '#F2C230' : skin.accentText,
    navSelection: endfield ? '#20FFFFFF' : '#22' + skin.accent.slice(1), line: finish?.line ?? skin.surface });
}


export function palette(id: string): Palette {
  return PALETTES.get(id) ?? nativeFallback();
}

export function appearanceTheme(id: string): CustomTheme {
  const selected = palette(id);
  const colors: CustomColors = {
    // 未显式设色的系统按钮沿用皮肤强调色；主界面把次要按钮显式改成半透明卡片色，
    // 只有主操作保留实心强调色，避免整屏都是实心按钮。
    brand: selected.accent,
    backgroundEmphasize: selected.accent,
    fontEmphasize: selected.accentText,
    fontOnPrimary: selected.onAccent,
    backgroundPrimary: selected.canvas,
    backgroundSecondary: selected.surface,
    fontPrimary: selected.ink,
    fontSecondary: selected.muted,
    compEmphasizeSecondary: selected.bubble,
  };
  return { colors: colors };
}



