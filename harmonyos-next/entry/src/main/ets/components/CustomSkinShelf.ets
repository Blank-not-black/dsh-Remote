import { UI_LANGUAGE, uiLabel } from '../services/UiLabels';
import { common } from '@kit.AbilityKit';
import { PALETTE_KEY, SKINS, palette } from '../services/Appearance';
import { CustomPack, WallLayout, SKIN_BYTES, SKIN_COLORS, SKIN_IMAGES, SKIN_LIMIT, packSkin, parseSkin } from '../services/CustomSkinFormat';
import { chooseSkinImage, installedSkins, removeSkin, saveSkin } from '../services/CustomSkinLibrary';
import { chooseDocument, exportDocument } from '../services/PortableDocuments';
import { SkinPattern } from './SkinBackdrop';
import { UiChip, UiGroupHead, UiPrimaryButton } from './UiKit';

const LABELS: string[] = ['背景', '面板', '正文', '辅助文字', '强调色', '按钮文字'];
const PICTURES: string[] = ['壁纸', '立绘', '头像', '聊天', '文件', '设备', '更多',
  '命令', '附件', '发送', '返回', '主机', '中转', '页面', '插件', '定时', '回执', '常规', '模型', '通知', '关于'];

function defaultPack(dark: boolean): CustomPack {
  const skin = SKINS[dark ? 0 : 2];
  const colors: Record<string, string> = { 'background': skin.canvas, 'panel': skin.surface, 'text': skin.ink,
    'muted': skin.muted, 'accent': skin.accent, 'onAccent': skin.onAccent };
  return { schema: 'dsh-skin', version: 1, id: 'phone-' + Date.now(), name: '我的皮肤',
    revision: 1, mode: dark ? 'dark' : 'light', colors: colors };
}

@Component
export struct CustomSkinShelf {
  @StorageProp(UI_LANGUAGE) private uiLanguage: string = 'zh';
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @State private rows: CustomPack[] = [];
  @State private draft: CustomPack = defaultPack(true);
  @State private editing: boolean = false;
  @State private colorEditor: boolean = false;
  @State private expected: number = 0;
  @State private slot: number = 0;
  @State private erase: string = '';
  @State private busy: boolean = false;
  @State private note: string = '';
  private alive: boolean = false;
  onSelect: (id: string) => void = () => {};

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  aboutToAppear(): void {
    this.alive = true;
    this.perform(async () => { this.rows = await installedSkins(this.context()); }, '读取皮肤库失败，请稍后重试。');
  }

  aboutToDisappear(): void {
    this.alive = false;
  }

  private async perform(action: () => Promise<void>, hint: string): Promise<void> {
    if (this.busy || !this.alive) return;
    this.busy = true;
    this.note = '';
    try {
      await action();
    } catch (error) {
      if (!this.alive) return;
      const msg = (error as Error).message;
      this.note = msg === 'FULL' ? '皮肤库已满，请先删除一套。' : msg === 'STALE' ?
        '皮肤版本已改变，请重新打开皮肤库。' : hint;
    } finally {
      if (this.alive) this.busy = false;
    }
  }

  private start(pack: CustomPack, expected: number): void {
    this.erase = '';
    this.note = '';
    this.draft = pack;
    this.expected = expected;
    this.slot = 0;
    this.colorEditor = false;
    this.editing = true;
  }

  private edit(pack: CustomPack): void {
    const copy = JSON.parse(JSON.stringify(pack)) as CustomPack;
    copy.revision++;
    this.start(copy, pack.revision);
  }

  private async importFile(): Promise<void> {
    const text = await chooseDocument(this.context(), SKIN_BYTES);
    if (!text || !this.alive) return;
    const pack = parseSkin(text);
    const old = this.rows.find(row => row.id === pack.id);
    if (old && old.revision >= pack.revision) {
      this.note = '已安装同一皮肤的相同或更高版本，可编辑已有皮肤。';
      return;
    }
    this.start(pack, old?.revision ?? 0);
  }

  private async exportFile(row: CustomPack): Promise<void> {
    const saved = await exportDocument(this.context(), row.id + '.dshskin.json', JSON.stringify(row));
    if (saved && this.alive) this.note = '皮肤和所含图片已导出。';
  }

  private async commit(): Promise<void> {
    const context = this.context();
    const saved = await saveSkin(context, this.draft, this.expected);
    if (!this.alive) return;
    this.onSelect(packSkin(saved).id);
    this.editing = false;
    this.rows = await installedSkins(context);
    this.note = '已保存并使用「' + saved.name + '」。';
  }

  private async eraseSkin(key: string): Promise<void> {
    const context = this.context();
    await removeSkin(context, key);
    if (!this.alive) return;
    if (key === this.paletteId) this.onSelect(SKINS[0].id);
    this.erase = '';
    this.rows = await installedSkins(context);
    this.note = '已从本机删除。';
  }

  private setImage(slot: string, data: string): void {
    const images: Record<string, string> = {};
    const old = this.draft.images;
    if (old) {
      for (const name of Object.keys(old)) {
        if (name !== slot) images[name] = old[name];
      }
    }
    if (data) images[slot] = data;
    this.draft.images = images;
  }

  private async choosePicture(): Promise<void> {
    const slot = SKIN_IMAGES[this.slot];
    const picked = await chooseSkinImage(this.context(), slot);
    if (this.alive && picked) this.setImage(slot, picked);
  }

  private setLayout(field: string, value: number, fit: string = ''): void {
    const wall = JSON.parse(JSON.stringify(this.draft.wallpaper ?? {})) as WallLayout;
    if (fit) wall.fit = fit;
    if (field === 'opacity') wall.opacity = Math.round(value);
    if (field === 'x') wall.x = Math.round(value);
    if (field === 'y') wall.y = Math.round(value);
    if (field === 'tileSize') wall.tileSize = Math.round(value);
    this.draft.wallpaper = wall;
  }

  private updateColor(key: string, value: string): void {
    const colors: Record<string, string> = {};
    for (const name of SKIN_COLORS) colors[name] = name === key ? value : this.draft.colors[name];
    this.draft.colors = colors;
  }

  private color(key: string): ResourceColor {
    return /^#[0-9a-fA-F]{6}$/.test(this.draft.colors[key]) ? this.draft.colors[key] : palette(this.paletteId).panel2;
  }

  @Builder
  private installed(row: CustomPack) {
    Column({ space: 4 }) {
      Row({ space: 10 }) {
        Row().width(24).height(24).borderRadius(8).backgroundColor(row.colors.accent)
        Text(row.name + ' · v' + row.revision).fontSize(15).fontWeight(FontWeight.Medium)
          .fontColor(palette(this.paletteId).ink).layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        UiChip({ label: this.paletteId === packSkin(row).id ? '使用中' : '使用', current: this.paletteId === packSkin(row).id,
          viewId: 'skin_use_' + row.id, onTap: () => this.onSelect(packSkin(row).id) })
      }.width('100%')
      if (this.erase === row.id) {
        Text('从本机删除这套皮肤和图片？').fontSize(13).fontColor(palette(this.paletteId).ink)
        Row({ space: 8 }) {
          UiChip({ label: '确认删除', onTap: () => this.perform(() => this.eraseSkin(packSkin(row).id), '删除失败，请重试。') })
          UiChip({ label: '保留', onTap: () => { this.erase = ''; } })
        }
      } else {
        Flex({ wrap: FlexWrap.Wrap }) {
          UiChip({ label: '编辑', onTap: () => this.edit(row) })
          UiChip({ label: '导出含图片', onTap: () => this.perform(() => this.exportFile(row), '导出失败，请检查存储空间。') })
          UiChip({ label: '删除', onTap: () => { this.erase = row.id; } })
        }.width('100%')
      }
    }.alignItems(HorizontalAlign.Start).width('100%')
  }

  @Builder
  private adjust(label: string, field: string, value: number) {
    Row() {
      Text(label + ' ' + value).fontSize(13).fontColor(palette(this.paletteId).muted).width(94)
      Slider({ value: value, min: field === 'tileSize' ? 32 : 0, max: field === 'tileSize' ? 512 : 100, step: 1 })
        .layoutWeight(1).selectedColor(palette(this.paletteId).accent)
        .onChange((next: number) => this.setLayout(field, next))
    }.width('100%')
  }

  @Builder
  private layout() {
    Flex({ wrap: FlexWrap.Wrap }) {
      UiChip({ label: '铺满', current: (this.draft.wallpaper?.fit ?? 'cover') === 'cover',
        onTap: () => this.setLayout('', 0, 'cover') })
      UiChip({ label: '适应', current: this.draft.wallpaper?.fit === 'contain', onTap: () => this.setLayout('', 0, 'contain') })
      UiChip({ label: '平铺', current: this.draft.wallpaper?.fit === 'tile', onTap: () => this.setLayout('', 0, 'tile') })
    }.width('100%')
    this.adjust('不透明度', 'opacity', this.draft.wallpaper?.opacity ?? 32)
    if (this.draft.wallpaper?.fit === 'tile') {
      this.adjust('平铺大小', 'tileSize', this.draft.wallpaper?.tileSize ?? 128)
    } else {
      this.adjust('水平位置', 'x', this.draft.wallpaper?.x ?? 50)
      this.adjust('垂直位置', 'y', this.draft.wallpaper?.y ?? 50)
    }
  }

  @Builder
  private editor() {
    Text(this.draft.id + ' · v' + this.draft.revision + (this.expected ? ' 将替换本机 v' + this.expected : ''))
      .fontSize(12).fontColor(palette(this.paletteId).muted).maxLines(2)
    TextInput({ text: this.draft.name, placeholder: uiLabel('皮肤名称', this.uiLanguage) }).maxLength(40)
      .backgroundColor(palette(this.paletteId).panel2).fontColor(palette(this.paletteId).ink)
      .onChange(value => { this.draft.name = value; })
    Stack() {
      if (this.draft.images?.wallpaper) {
        Row().width('100%').height('100%')
          .backgroundImage(this.draft.images?.wallpaper ?? '', this.draft.wallpaper?.fit === 'tile' ? ImageRepeat.XY : ImageRepeat.NoRepeat)
          .backgroundImageSize(this.draft.wallpaper?.fit === 'tile' ? { width: this.draft.wallpaper?.tileSize ?? 128 } :
            this.draft.wallpaper?.fit === 'contain' ? ImageSize.Contain : ImageSize.Cover)
          .backgroundImagePosition({ x: String(this.draft.wallpaper?.x ?? 50) + '%', y: String(this.draft.wallpaper?.y ?? 50) + '%' })
          .opacity((this.draft.wallpaper?.opacity ?? 32) / 100)
      }
      if (this.draft.pattern === 'grid' || this.draft.pattern === 'dots') {
        SkinPattern({ mode: this.draft.pattern, accent: this.draft.colors.accent })
      }
      Row({ space: 8 }) {
        if (this.draft.images?.[SKIN_IMAGES[this.slot]] && this.slot !== 0) {
          Image(this.draft.images?.[SKIN_IMAGES[this.slot]] ?? '').height(80).width(68).objectFit(ImageFit.Contain)
        }
        Column({ space: 6 }) {
          Text(this.draft.name).fontSize(17).fontWeight(FontWeight.Bold).fontColor(this.color('text')).maxLines(2)
          Text('配色预览').fontSize(13).fontColor(this.color('onAccent')).backgroundColor(this.color('accent'))
            .padding(6).borderRadius(this.draft.radius ?? 14)
        }.padding(12).backgroundColor(this.color('panel')).borderRadius(this.draft.radius ?? 14)
      }.constraintSize({ maxWidth: '90%' })
    }.width('100%').height(154).clip(true).backgroundColor(this.color('background')).borderRadius(10)
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
      Select(PICTURES.map((label): SelectOption => ({ value: label })))
        .selected(this.slot).value(PICTURES[this.slot]).onSelect((index: number) => { this.slot = index; })
      UiChip({ label: '选择图片', viewId: 'skin_photo', onTap: () => this.perform(() => this.choosePicture(), '请选择不超过 32 MB 的静态图片。') })
      if (this.draft.images?.[SKIN_IMAGES[this.slot]]) {
        UiChip({ label: '移除', onTap: () => this.setImage(SKIN_IMAGES[this.slot], '') })
      }
    }.width('100%')
    if (this.slot === 0 && this.draft.images?.wallpaper) this.layout()
    UiChip({ label: this.colorEditor ? '收起配色' : '编辑配色', onTap: () => { this.colorEditor = !this.colorEditor; } })
    if (this.colorEditor) {
      Row({ space: 6 }) {
        Text('重置配色').fontSize(13).fontColor(palette(this.paletteId).muted)
        UiChip({ label: '深色', current: this.draft.mode === 'dark',
          onTap: () => { this.draft.mode = 'dark'; this.draft.colors = defaultPack(true).colors; } })
        UiChip({ label: '浅色', current: this.draft.mode === 'light',
          onTap: () => { this.draft.mode = 'light'; this.draft.colors = defaultPack(false).colors; } })
      }
      Flex({ wrap: FlexWrap.Wrap }) {
        UiChip({ label: '无纹理', current: (this.draft.pattern ?? 'none') === 'none', onTap: () => { this.draft.pattern = 'none'; } })
        UiChip({ label: '点阵', current: this.draft.pattern === 'dots', onTap: () => { this.draft.pattern = 'dots'; } })
        UiChip({ label: '网格', current: this.draft.pattern === 'grid', onTap: () => { this.draft.pattern = 'grid'; } })
      }.width('100%')
      Row() {
        Text('圆角 ' + (this.draft.radius ?? 14)).fontSize(13).fontColor(palette(this.paletteId).muted).width(70)
        Slider({ value: this.draft.radius ?? 14, min: 0, max: 24, step: 1 }).layoutWeight(1)
          .selectedColor(palette(this.paletteId).accent).onChange((value: number) => { this.draft.radius = Math.round(value); })
      }.width('100%')
      ForEach(SKIN_COLORS, (key: string, index: number) => {
        Row({ space: 12 }) {
          Text(LABELS[index]).fontSize(13).fontColor(palette(this.paletteId).muted).width(70)
          Row().width(20).height(20).borderRadius(6).backgroundColor(this.color(key))
          TextInput({ text: this.draft.colors[key], placeholder: '#RRGGBB' }).maxLength(7).layoutWeight(1)
            .backgroundColor(palette(this.paletteId).panel2).fontColor(palette(this.paletteId).ink)
            .onChange(value => this.updateColor(key, value))
        }.width('100%')
      }, (key: string) => key)
    }
    Text(uiLabel('图片存于本机，导出时一并包含。', this.uiLanguage))
      .fontSize(12).fontColor(palette(this.paletteId).muted)
    Flex({ wrap: FlexWrap.Wrap }) {
      UiPrimaryButton({ label: this.expected ? '确认更新并使用' : '保存并使用', viewId: 'skin_save',
        onTap: () => this.perform(() => this.commit(), '保存失败，请检查名称、颜色对比度、图片及总大小（最多 2 MB）。') })
      UiChip({ label: '取消', onTap: () => { this.editing = false; this.note = ''; } })
    }.width('100%')
  }

  build() {
    Column({ space: 8 }) {
      UiGroupHead({ title: '我的皮肤 · ' + this.rows.length + '/' + SKIN_LIMIT, viewId: 'skin_library' })
      if (this.editing) {
        this.editor()
      } else {
        Flex({ wrap: FlexWrap.Wrap }) {
          UiChip({ label: '制作皮肤', viewId: 'skin_create', isEnabled: this.rows.length < SKIN_LIMIT,
            onTap: () => this.start(defaultPack(true), 0) })
          UiChip({ label: '导入皮肤包', viewId: 'skin_import',
            onTap: () => this.perform(() => this.importFile(), '无法导入，请选择有效的 2 MB 以内的 DSH 皮肤包。') })
        }.width('100%')
        ForEach(this.rows, (row: CustomPack) => {
          this.installed(row)
        }, (row: CustomPack) => packSkin(row).id)
      }
      if (this.note || this.busy) {
        Text(this.busy ? '处理中…' : this.note).fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start).enabled(!this.busy)
  }
}
