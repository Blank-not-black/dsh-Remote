import type { CustomColors, CustomTheme } from '@kit.ArkUI';

export const PALETTE_KEY = 'dsh_remote_palette';

// —— 与 Web/Android 对齐的几何常量（docs/harmonyos-ui-parity.md 第 1、2 节）——
// 1px ≈ 1vp；页面重排时从这里取尺寸，不要在组件里散落魔法数字。
export const APP_RADIUS_DEFAULT = 14;

export interface ControlHeight {
  mini: number;
  input: number;
  icon: number;
}

export const CONTROL_HEIGHT: ControlHeight = { mini: 32, input: 44, icon: 34 };

export interface SpaceScale {
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
}

export const SPACE: SpaceScale = { xs: 4, sm: 8, md: 12, lg: 14, xl: 16 };

export interface FontScale {
  caption: number;
  meta: number;
  body: number;
  title: number;
  button: number;
  page: number;
  stat: number;
}

export const FONT: FontScale = { caption: 11, meta: 12, body: 13, title: 15, button: 13, page: 24, stat: 21 };

// —— 背景立绘与面板磨砂的可调常量（真机观感微调优先改这里，组件里不再散落数字）——
// 面板/列表的模糊半径：只模糊背景、不叠材料色，配合 panelGlass 才能透出立绘。
// `backgroundBlurStyle` 在真机画的是接近不透明的材料层，会盖住半透明底色，面板请用 backdropBlur。
// 26 时人物只剩色块，14 保留磨砂感但能认出轮廓/发色/服装；再轻会更像半透明而非磨砂。
export const PANEL_BLUR_RADIUS = 14;

// 次要文字向 ink 混入的比例：给面板玻璃留对比度余量（14 套皮肤统一），见 harmonyos-skins §5。
export const MUTED_INK_MIX = 0.05;

export interface ArtworkOpacity {
  wallpaper: number;
  lineArt: number;
}

export interface ArtworkOpacityLevels {
  full: ArtworkOpacity;
  panel: ArtworkOpacity;
  quiet: ArtworkOpacity;
}

// 立绘/线稿不透明度：full 对话页完整展示；panel 其余页面尽量让人物可见（上限由 harmonyos-contrast 的
// 最坏情况约束）；quiet 启动/未连接首屏只保留氛围。改完必须复跑对比度测试。
// panel.wallpaper 曾试到 0.85：按「纯黑立绘 85% 叠水洗 + 76.9% panelGlass」muted 只剩 3.73；
// 0.55 + muted 向 ink 混 5% 后最坏 4.56，再往上到 0.58 只剩 4.48，故停在 0.55。
export const ARTWORK_OPACITY: ArtworkOpacityLevels = {
  full: { wallpaper: 0.43, lineArt: 0.22 },
  panel: { wallpaper: 0.55, lineArt: 0.5 },
  quiet: { wallpaper: 0.12, lineArt: 0.1 },
};

export interface ArtworkSize {
  lineArtWidth: string;
  lineArtHeight: string;
  wallpaperWidth: string;
  wallpaperHeight: string;
}

export interface ArtworkSizeLevels {
  full: ArtworkSize;
  panel: ArtworkSize;
  quiet: ArtworkSize;
}

// 立绘尺寸（百分比字符串）：panel 页面把人物放大，保证落在玻璃/内容之间仍可见；full/quiet 维持原尺寸。
export const ARTWORK_SIZE: ArtworkSizeLevels = {
  full: { lineArtWidth: '74%', lineArtHeight: '57%', wallpaperWidth: '54%', wallpaperHeight: '55%' },
  panel: { lineArtWidth: '78%', lineArtHeight: '60%', wallpaperWidth: '72%', wallpaperHeight: '66%' },
  quiet: { lineArtWidth: '74%', lineArtHeight: '57%', wallpaperWidth: '54%', wallpaperHeight: '55%' }
};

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
  customRadius?: number;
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

const personalPalettes = new Map<string, Skin>();

export function findSkin(id: string): Skin | undefined {
  return personalPalettes.get(id) ?? SKINS.find(skin => skin.id === id);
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
  // 更透的面板玻璃：分组容器/列表容器专用，让底下的皮肤立绘透出来（#C4 ≈ 76.9% surface）。
  panelGlass: ResourceColor;
  navGlass: ResourceColor;
  navInk: ResourceColor;
  navAccent: ResourceColor;
  navSelection: ResourceColor;
  line: ResourceColor;
  // —— 对齐 Web theme-vars.css 的派生令牌（docs/harmonyos-ui-parity.md 第 3 节）——
  bg2: ResourceColor;
  panel2: ResourceColor;
  accentSoft: ResourceColor;
  accentLine: ResourceColor;
  textDisabled: ResourceColor;
  codeBg: ResourceColor;
  overlay: ResourceColor;
  shadow: ResourceColor;
  success: ResourceColor;
  successSoft: ResourceColor;
  successLine: ResourceColor;
  warning: ResourceColor;
  warningSoft: ResourceColor;
  warningLine: ResourceColor;
  error: ResourceColor;
  errorSoft: ResourceColor;
  errorLine: ResourceColor;
  info: ResourceColor;
  infoSoft: ResourceColor;
  infoLine: ResourceColor;
  radius: number;
}

// —— 颜色派生纯函数：皮肤色统一是 #RRGGBB，新令牌全部由皮肤色算出，不写死任何一套皮肤的 hex ——
const HEX_DIGITS = '0123456789ABCDEF';
// 语义色基准（暗色皮肤对齐 Web「默认深空」，亮色皮肤用深一档，保证浅底上的对比度）。
const SEMANTIC_DARK: string[] = ['#4BCF7E', '#FF9E64', '#FF8F6B', '#7DCFFF'];
const SEMANTIC_LIGHT: string[] = ['#237A46', '#965A0B', '#B7423F', '#2563C0'];

function channel(hex: string, start: number): number {
  const hi = HEX_DIGITS.indexOf(hex.charAt(start).toUpperCase());
  const lo = HEX_DIGITS.indexOf(hex.charAt(start + 1).toUpperCase());
  return Math.max(0, hi) * 16 + Math.max(0, lo);
}

function hex2(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(value)));
  return HEX_DIGITS.charAt(Math.floor(clamped / 16)) + HEX_DIGITS.charAt(clamped % 16);
}

// 线性混色：weightTo 是目标色 to 的占比（0 = 全 from，1 = 全 to），输出 #RRGGBB。
export function mixHex(from: string, to: string, weightTo: number): string {
  const ratio = Math.max(0, Math.min(1, weightTo));
  return '#' + hex2(channel(from, 1) * (1 - ratio) + channel(to, 1) * ratio)
    + hex2(channel(from, 3) * (1 - ratio) + channel(to, 3) * ratio)
    + hex2(channel(from, 5) * (1 - ratio) + channel(to, 5) * ratio);
}

// ArkUI 的 #AARRGGBB：给 6 位色补两位 alpha（soft=1F≈12%，line=66≈40%）。
export function withAlpha(hex: string, alphaHex: string): string {
  return '#' + alphaHex.toUpperCase() + hex.slice(1).toUpperCase();
}

function linearize(value: number): number {
  return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
}

// WCAG 相对亮度（0 黑 → 1 白）；用于按真实底色判断皮肤明暗，而不是只信 skin.dark 标记。
export function luminance(hex: string): number {
  return 0.2126 * linearize(channel(hex, 1) / 255)
    + 0.7152 * linearize(channel(hex, 3) / 255)
    + 0.0722 * linearize(channel(hex, 5) / 255);
}

export function isDarkColor(hex: string): boolean {
  return luminance(hex) < 0.42;
}

// —— WCAG 对比度与可读性收敛（纯函数：只依赖传入的 hex，新增皮肤自动受同一套规则保护）——
// 两个不透明 #RRGGBB 的相对亮度比（1..21）。
export function contrastRatio(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  const light = Math.max(a, b);
  const dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}

// 把 ArkUI 的 #AARRGGBB 按 alpha 合成到不透明底色上，得到实际看到的 #RRGGBB。
export function compositeHex(hex: string, background: string): string {
  const alpha = hex.length === 9 ? channel(hex, 1) / 255 : 1;
  const offset = hex.length === 9 ? 2 : 0;
  return '#' + hex2(channel(hex, 1 + offset) * alpha + channel(background, 1) * (1 - alpha))
    + hex2(channel(hex, 3 + offset) * alpha + channel(background, 3) * (1 - alpha))
    + hex2(channel(hex, 5 + offset) * alpha + channel(background, 5) * (1 - alpha));
}

// 保持色相，按 1% 小步幅向黑/白收敛，直到在 bgHex 上达到 minRatio；已达标则原样返回。
// 方向由底色亮度决定：浅底向黑收敛、深底向白收敛，只做「刚好够」的最小改动。
export function ensureContrast(hex: string, bgHex: string, minRatio: number): string {
  if (contrastRatio(hex, bgHex) >= minRatio) return hex;
  const target = luminance(bgHex) >= 0.18 ? '#000000' : '#FFFFFF';
  for (let step = 1; step <= 100; step++) {
    const candidate = mixHex(hex, target, step / 100);
    if (contrastRatio(candidate, bgHex) >= minRatio) return candidate;
  }
  return target;
}

// 同一个文字令牌会落在多个底色上（页面 / 卡片 / 按压态 / chip / 胶囊），
// 逐底色收敛到全部达标；同侧底色方向一致，通常一两轮即稳定。
function ensureContrastOn(hex: string, backgrounds: string[], minRatio: number): string {
  let text = hex;
  for (let pass = 0; pass < 4; pass++) {
    let next = text;
    for (const background of backgrounds) next = ensureContrast(next, background, minRatio);
    if (next === text) return text;
    text = next;
  }
  return text;
}

// accent 是品牌色（色相不动）。前景优先用皮肤自己的 onAccent；不达标时按实测在
// onAccent 与 ink 之间取更优者，两者都不够才把 onAccent 向黑/白收敛。
function onAccentFor(skin: Skin): string {
  if (contrastRatio(skin.onAccent, skin.accent) >= 4.5) return skin.onAccent;
  if (contrastRatio(skin.ink, skin.accent) >= 4.5) return skin.ink;
  return ensureContrast(skin.onAccent, skin.accent, 4.5);
}

// 语义色在 UI 里当文字用（状态胶囊、停止本轮按钮、GenUI callout），底色是
// surface/canvas/bg2 以及由它自己 12% 派生的 soft 底；soft 会随笔调整而变，
// 所以按「调整后的颜色」迭代到稳定。
function semanticText(base: string, skin: Skin, bg2: string, panel2: string): string {
  let color = base;
  for (let pass = 0; pass < 3; pass++) {
    const softOnCanvas = compositeHex(withAlpha(color, '1F'), skin.canvas);
    const softOnSurface = compositeHex(withAlpha(color, '1F'), skin.surface);
    const next = ensureContrastOn(color,
      [skin.canvas, skin.surface, bg2, panel2, softOnCanvas, softOnSurface], 4.5);
    if (next === color) return color;
    color = next;
  }
  return color;
}

// 语义色：ResourceColor 不能参与运算，所以按皮肤明暗取固定基准 hex，再派生 soft/line。
function semanticFor(dark: boolean): string[] {
  return dark ? SEMANTIC_DARK : SEMANTIC_LIGHT;
}

function nativePalette(): Palette {
  return { canvas: $r('app.color.canvas'), surface: $r('app.color.surface'), ink: $r('app.color.ink'),
    muted: $r('app.color.muted'), accent: $r('app.color.accent'), accentText: $r('app.color.accent'),
    onAccent: '#FFFFFF', bubble: $r('app.color.bubble'), card: $r('app.color.surface'),
    article: '#00000000', glass: $r('app.color.surface'), panelGlass: '#C4161B22',
    navGlass: $r('app.color.surface'),
    navInk: $r('app.color.muted'), navAccent: $r('app.color.accent'), navSelection: $r('app.color.bubble'),
    line: $r('app.color.bubble'),
    // 首帧/偏好缺失时的回退：能取资源色的用 $r，不能运算的派生值用固定值（默认皮肤口径）。
    bg2: '#12171D', panel2: '#32363D', accentSoft: '#1F58A6FF', accentLine: '#6658A6FF',
    textDisabled: '#6D747E', codeBg: '#47000000', overlay: '#A805070E', shadow: '#66000000',
    success: $r('app.color.positive'), successSoft: '#1F4BCF7E', successLine: '#664BCF7E',
    warning: $r('app.color.warning'), warningSoft: '#1FFF9E64', warningLine: '#66FF9E64',
    error: $r('app.color.danger'), errorSoft: '#1FFF8F6B', errorLine: '#66FF8F6B',
    info: $r('app.color.accent'), infoSoft: '#1F7DCFFF', infoLine: '#667DCFFF',
    radius: APP_RADIUS_DEFAULT };
}

// 原生回退只在真机上按需构造，避免模块加载阶段访问 $r（Node 测试可直接加载本文件）。
let native: Palette | undefined = undefined;

function nativeFallback(): Palette {
  if (!native) native = nativePalette();
  return native;
}

const PALETTES = new Map<string, Palette>();
function cachePalette(skin: Skin): void {
  const finish = skinFinish(skin.id);
  const endfield = skin.id === 'penguin' || skin.id === 'penguin-night';
  const dark = isDarkColor(skin.canvas);
  const semantic = semanticFor(dark);
  const bg2 = dark ? mixHex(skin.canvas, skin.surface, 0.55) : mixHex(skin.canvas, '#000000', 0.03);
  const panel2 = mixHex(skin.surface, dark ? '#FFFFFF' : '#000000', 0.12);
  const card = '#E8' + skin.surface.slice(1);
  const accentSoft = withAlpha(skin.accent, '1F');
  const navGlass = endfield ? '#ED24292E' : '#E6' + skin.surface.slice(1);
  const navBackdrop = compositeHex(navGlass, skin.canvas);
  // 文字类令牌按真实底色收敛（不写死任何皮肤的值）：ink/muted 覆盖页面、卡片与按压表面，
  // accentText 还会落在 accentSoft chip / 未读 badge 上，nav 文字落在合成后的 navGlass 上。
  // muted 先按真实底色收敛，再向 ink 混 MUTED_INK_MIX（5%）：磨砂面板上 12sp 小字需要这点对比度余量，
  // 全局变化很小（每通道最多 4/255），详见 docs/harmonyos-skins.md §5。
  const ink = ensureContrastOn(skin.ink,
    [skin.canvas, skin.surface, bg2, panel2, compositeHex(card, skin.canvas)], 4.5);
  const mutedBase = ensureContrastOn(skin.muted, [skin.canvas, skin.surface, bg2, panel2], 4.5);
  const muted = mixHex(mutedBase, ink, MUTED_INK_MIX);
  const accentText = ensureContrastOn(skin.accentText,
    [skin.canvas, skin.surface, compositeHex(accentSoft, skin.canvas)], 4.5);
  const onAccent = onAccentFor(skin);
  const navInk = ensureContrast(endfield ? '#C8CDD2' : muted, navBackdrop, 4.5);
  const navAccent = ensureContrast(endfield ? '#F2C230' : accentText, navBackdrop, 4.5);
  const success = semanticText(semantic[0], skin, bg2, panel2);
  const warning = semanticText(semantic[1], skin, bg2, panel2);
  const error = semanticText(semantic[2], skin, bg2, panel2);
  const info = semanticText(semantic[3], skin, bg2, panel2);
  PALETTES.set(skin.id, {
    canvas: skin.canvas, surface: skin.surface, ink: ink, muted: muted,
    accent: skin.accent, accentText: accentText, onAccent: onAccent,
    bubble: '#26' + skin.accent.slice(1), card: card,
    article: '#EB' + skin.surface.slice(1), glass: '#DA' + skin.surface.slice(1),
    // 面板玻璃比 glass 更透：#B3 会让 ryo 这类浅色皮肤的 muted 在立绘最暗处掉到 4.28，#BD 只有 4.49；
    // #C4（76.9%）是最坏情况仍 ≥4.5 的最小一档（实测 muted 4.62 / ink 9.46），只给分组容器与列表容器。
    panelGlass: '#C4' + skin.surface.slice(1),
    navGlass: navGlass,
    navInk: navInk, navAccent: navAccent,
    navSelection: endfield ? '#20FFFFFF' : '#22' + skin.accent.slice(1), line: finish?.line ?? skin.surface,
    // bg2：暗色皮肤取 canvas→surface 的中间色（Web #11161E 的近似），亮色皮肤把 canvas 压暗 3%。
    bg2: bg2,
    // panel2：按压态/次级表面，surface 向明暗反差方向混 12%。
    panel2: panel2,
    accentSoft: accentSoft, accentLine: withAlpha(skin.accent, '66'),
    // textDisabled：muted 与 surface 的中间色（约 60% muted 权重），只要求「可辨」。
    textDisabled: ensureContrast(mixHex(muted, skin.surface, 0.4), skin.surface, 2.0),
    codeBg: dark ? '#47000000' : '#0F000000',
    overlay: '#A805070E', shadow: '#66000000',
    success: success, successSoft: withAlpha(success, '1F'), successLine: withAlpha(success, '66'),
    warning: warning, warningSoft: withAlpha(warning, '1F'), warningLine: withAlpha(warning, '66'),
    error: error, errorSoft: withAlpha(error, '1F'), errorLine: withAlpha(error, '66'),
    info: info, infoSoft: withAlpha(info, '1F'), infoLine: withAlpha(info, '66'),
    radius: skin.customRadius ?? finish?.radius ?? APP_RADIUS_DEFAULT
  });
}


for (const skin of SKINS) cachePalette(skin);

export function registerCustomSkin(skin: Skin): void {
  if (!skin.id.startsWith('custom:')) return;
  personalPalettes.set(skin.id, skin);
  cachePalette(skin);
}

export function forgetCustomSkin(id: string): void {
  if (!personalPalettes.delete(id)) return;
  PALETTES.delete(id);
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
