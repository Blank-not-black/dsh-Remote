import { common } from '@kit.AbilityKit';
import { fileUri, picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { FileDownload, StagedFile, removeStaged, saveToDevice } from '../services/FileDownload';
import { FileUpload, UploadPhase } from '../services/FileUpload';
import { HostDirectory, HostFileEntry, HostFileLink, HostFileScope, HostFileSelection, HostPreview, boundedParent,
  fileSizeText, uploadLocksNavigation, uploadRefreshScope, uploadScope } from '../services/HostFiles';
import { MarkdownView } from './MarkdownView';
import { previewImageBytes } from '../services/ChatImages';
import { BackgroundFileTransfer, FileTransferKind, FileTransferSupport, transferSupportLabel } from '../services/BackgroundFileTransfer';
import { FONT, PANEL_BLUR_RADIUS, PALETTE_KEY, SPACE, palette } from '../services/Appearance';
import { computeLayoutMetrics, fileTitleLines, normalizeFontScale } from '../services/AdaptiveLayout';
import type { LayoutMetrics } from '../services/AdaptiveLayout';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton, UiRow } from './UiKit';

const DELIVERY_IMAGE_BYTES = 8 * 1024 * 1024;

@Component
export struct HostFilesPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection: Connection = { address: '', token: '' };
  @Prop initialPath: string = '';
  @Prop initialFile?: HostFileLink = undefined;
  @Prop @Watch('back') backSignal: number = 0;
  @Prop pickingDirectory: boolean = false;
  @Prop foreground: boolean = true;
  onExit: () => void = () => {};
  onInbox?: () => void;
  onCreateWorkspace?: (parent: string) => void;
  @State private pulling: boolean = false;
  private userPaused: boolean = false;
  onChooseDirectory: (path: string) => void = () => {};
  @State private directory?: HostDirectory = undefined;
  @State private parents: string[] = [];
  @State private rootsVisible: boolean = false;
  @State private selected?: HostFileSelection = undefined;
  @State private preview?: HostPreview = undefined;
  @State private picture?: image.PixelMap = undefined;
  @State private pictureSize?: number = undefined;
  @State private staged?: StagedFile = undefined;
  @State private loading: boolean = false;
  @State private downloading: boolean = false;
  @State private exporting: boolean = false;
  @State private downloaded: number = 0;
  @State private total: number = 0;
  @State private message: string = '';
  @State private uploadName: string = '';
  @State private uploadBusy: boolean = false;
  @State private uploadPicker: boolean = false;
  @State private uploadCleaning: boolean = false;
  @State private uploadDiscardOnly: boolean = false;
  @State private uploadStarted: boolean = false;
  @State private uploadPhase: UploadPhase = 'preparing';
  @State private uploadOffset: number = 0;
  @State private uploadTotal: number = 0;
  @State private backgroundSupport: FileTransferSupport = 'idle';
  private active: boolean = false;
  private reader?: Gateway;
  private transfer?: FileDownload;
  private upload?: FileUpload;
  private uploadScope?: HostFileScope = undefined;
  private backgroundTransfer?: BackgroundFileTransfer;
  private generation: number = 0;
  // 多设备/字体放大：文件页自身也跟随窗口尺寸收窄内边距与内容上限。
  @State private viewportWidth: number = 0;
  @State private viewportHeight: number = 0;
  @State private fontScale: number = 1;
  // 打开文件页时带进来的工作目录（会话 cwd / 工作区目录），页头「DSH 工作区」段用它跳转。
  private workspaceRoot: string = '';

  private metrics(): LayoutMetrics {
    return computeLayoutMetrics(this.viewportWidth, this.viewportHeight, this.fontScale);
  }

  private readFontScale(): number {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    return normalizeFontScale(context?.config.fontSizeScale);
  }

  private syncViewport(width?: number, height?: number): void {
    if (typeof width === 'number' && Number.isFinite(width) && width > 0) this.viewportWidth = width;
    if (typeof height === 'number' && Number.isFinite(height) && height > 0) this.viewportHeight = height;
    this.fontScale = this.readFontScale();
  }

  aboutToAppear(): void {
    this.active = true;
    this.syncViewport();
    this.workspaceRoot = this.initialPath;
    if (this.initialFile) {
      const file: HostFileSelection = { path: this.initialFile.path, name: this.initialFile.name };
      void this.openFile(file);
    } else {
      void this.openDirectory(this.initialPath, [], !!this.initialPath);
    }
  }

  aboutToDisappear(): void {
    this.active = false;
    this.generation++;
    this.reader?.close();
    this.clearPicture();
    this.transfer?.cancel();
    this.backgroundTransfer?.finish();
    this.backgroundTransfer = undefined;
    if (!this.uploadCleaning) void this.upload?.discard().catch(() => {});
    this.uploadScope = undefined;
    const staged = this.staged;
    if (staged && !this.exporting) void removeStaged(staged.path);
  }

  private beginBackgroundTransfer(context: common.UIAbilityContext, kind: FileTransferKind,
    stop: () => void): BackgroundFileTransfer {
    const task = new BackgroundFileTransfer(context, kind, support => {
      if (this.active && this.backgroundTransfer === task) this.backgroundSupport = support;
    }, () => {
      if (this.active && this.backgroundTransfer === task) stop();
    });
    this.backgroundTransfer = task;
    task.start();
    return task;
  }

  private finishBackgroundTransfer(task: BackgroundFileTransfer, complete: boolean = false): void {
    task.finish(complete);
    if (this.backgroundTransfer === task) this.backgroundTransfer = undefined;
  }

  private replaceReader(): Gateway {
    this.reader?.close();
    const reader = new Gateway(this.connection);
    this.reader = reader;
    return reader;
  }

  private current(generation: number): boolean {
    return this.active && generation === this.generation;
  }

  // 系统选择器和已选上传目标存在期间，目录导航必须停在当前目录，
  // 否则页头路径、「上传到此目录」和实际上传目标会互相矛盾。
  // 用 @State uploadName 而不是私有 upload 对象，取消/完成待上传后局部刷新也能解锁。
  private navigationLocked(): boolean {
    return uploadLocksNavigation(this.uploadPicker, this.uploadName !== '');
  }

  private error(error: Object): string {
    return error instanceof GatewayError ? error.message : '文件操作失败，请重试。';
  }

  private async openDirectory(path: string, parents: string[], fallback: boolean = false): Promise<void> {
    // 所有目录跳转都从里走：选择器打开或待上传/上传中一律拒绝，避免 rootList 等入口绕过；
    // 上传完成时先清空 uploadName，再主动刷新目标目录，因此不会挡这次刷新。
    if (this.navigationLocked()) return;
    const generation = ++this.generation;
    const reader = this.replaceReader();
    this.loading = true;
    this.rootsVisible = false;
    this.message = '';
    try {
      let directory: HostDirectory;
      try {
        directory = await reader.fileDirectory(path);
      } catch (error) {
        if (!fallback || !(error instanceof GatewayError && [400, 403, 404].includes(error.status))) throw new GatewayError(this.error(error));
        if (!this.current(generation)) return;
        directory = await reader.fileDirectory('');
        if (this.current(generation)) this.message = '工作区目录不可用，已打开主机默认目录。';
      }
      if (this.current(generation)) {
        this.directory = directory;
        this.parents = parents;
      }
    } catch (error) {
      if (this.current(generation)) this.message = this.error(error);
    } finally {
      if (this.current(generation)) this.loading = false;
    }
  }

  private async openEntry(entry: HostFileEntry): Promise<void> {
    if (this.loading || this.navigationLocked()) return;
    if (entry.type === 'dir') {
      await this.openDirectory(entry.path, this.directory ? [...this.parents, this.directory.path] : []);
      return;
    }
    await this.openFile(entry);
  }

  private async openFile(entry: HostFileSelection): Promise<void> {
    const generation = ++this.generation;
    const reader = this.replaceReader();
    this.selected = entry;
    this.preview = undefined;
    this.clearPicture();
    this.loading = true;
    this.message = '';
    const picture = !!this.initialFile && /\.(?:png|jpe?g|gif|webp)$/i.test(entry.name);
    try {
      if (picture) {
        const snapshot = await reader.fileSnapshot(entry.path);
        if (!this.current(generation)) return;
        this.pictureSize = snapshot.size;
        if (snapshot.size <= 0 || snapshot.size > DELIVERY_IMAGE_BYTES) throw new GatewayError('图片超出预览大小限制。', true, 413);
        const bytes = await reader.fileRange(entry.path, snapshot, 0, snapshot.size - 1);
        if (!this.current(generation)) return;
        const rendered = await previewImageBytes(new Uint8Array(bytes));
        if (this.current(generation)) this.picture = rendered;
        else await rendered.release();
      } else {
        const preview = await reader.filePreview(entry.path);
        if (this.current(generation)) this.preview = preview;
      }
    } catch (error) {
      if (!this.current(generation)) return;
      const status = error instanceof GatewayError ? error.status : 0;
      this.message = status === 415 ? '此文件可下载保存。' :
        status === 413 ? '文件超过主机的预览大小限制，可下载保存。' :
        status === 404 && this.initialFile ? '主机上的交付文件已找不到。' :
        picture && !(error instanceof GatewayError) ? '无法预览此图片，可下载保存。' : this.error(error);
    } finally {
      if (this.current(generation)) this.loading = false;
    }
  }

  private parent(): string | undefined {
    return this.parents[this.parents.length - 1] ?? (this.directory ? boundedParent(this.directory) : undefined);
  }

  private up(): void {
    const parent = this.parent();
    if (parent) void this.openDirectory(parent, this.parents.slice(0, -1));
  }

  private back(): void {
    if (this.exporting || this.uploadPicker || this.uploadCleaning) return;
    if (this.upload) {
      if (!this.uploadBusy || this.uploadPhase !== 'finishing') void this.discardUpload();
    } else if (this.downloading) {
      this.transfer?.cancel();
    } else if (this.selected) {
      this.generation++;
      this.reader?.close();
      this.selected = undefined;
      this.preview = undefined;
      this.clearPicture();
      this.loading = false;
      this.message = '';
      this.clearStage();
      if (this.initialFile) this.onExit();
    } else if (this.rootsVisible) {
      this.rootsVisible = false;
    } else if (this.parent()) {
      this.up();
    } else {
      this.onExit();
    }
  }

  private async pickUpload(): Promise<void> {
    const directory = this.directory;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (!directory || !context || this.loading || this.uploadPicker || this.upload) return;
    // 目标在打开选择器前就固定，等待系统界面期间即使页面状态变化也不跟着漂移。
    const target = uploadScope(directory.path, this.parents);
    const generation = this.generation;
    this.uploadPicker = true;
    this.message = '';
    try {
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = 1;
      const uris = await new picker.DocumentViewPicker(context).select(options);
      if (!this.current(generation) || !uris[0]) return;
      const name = new fileUri.FileUri(uris[0]).name;
      if (!name || name === '.' || name === '..' || /[\\/\x00]/.test(name)) {
        this.message = '所选文件名不受主机支持。';
        return;
      }
      this.upload = new FileUpload(this.connection, target.path, name, uris[0], context.cacheDir);
      this.uploadScope = target;
      this.uploadName = name;
      this.uploadStarted = false;
      this.uploadDiscardOnly = false;
    } catch {
      if (this.current(generation)) {
        this.uploadScope = undefined;
        this.message = '未能读取所选文件。';
      }
    } finally {
      // 选择器确认、取消或页面已切换时都要解锁，不能把上传按钮永久卡在禁用状态。
      if (this.active) this.uploadPicker = false;
    }
  }

  private async sendUpload(): Promise<void> {
    const upload = this.upload;
    const scope = this.uploadScope;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (!upload || !scope || !context || this.uploadBusy || this.uploadCleaning || this.uploadDiscardOnly) return;
    this.userPaused = false;
    this.uploadStarted = true;
    this.uploadBusy = true;
    this.uploadPhase = 'preparing';
    this.message = '';
    const background = this.beginBackgroundTransfer(context, 'upload', () => upload.pause());
    try {
      await upload.start((phase: UploadPhase, offset: number, total: number) => {
        if (this.active && this.upload === upload && !this.uploadCleaning) {
          this.uploadPhase = phase;
          this.uploadOffset = offset;
          this.uploadTotal = total;
          if (phase === 'uploading') background.report(offset, total);
        }
      });
      this.finishBackgroundTransfer(background, true);
      if (this.active && this.upload === upload && !this.uploadCleaning) {
        const route = uploadRefreshScope(scope);
        this.upload = undefined;
        this.uploadName = '';
        this.uploadScope = undefined;
        const refresh = this.openDirectory(route.path, route.parents);
        this.message = '已上传并核对文件。';
        await refresh;
      }
    } catch (error) {
      if (this.active && this.upload === upload && !this.uploadCleaning) {
        this.message = this.userPaused ? '上传已暂停，继续时会核对已上传的部分。' : this.error(error);
      }
    } finally {
      this.finishBackgroundTransfer(background);
      if (this.active) this.uploadBusy = false;
    }
  }

  private async discardUpload(): Promise<void> {
    const upload = this.upload;
    if (!upload || this.uploadCleaning || (this.uploadBusy && this.uploadPhase === 'finishing')) return;
    this.uploadCleaning = true;
    this.uploadDiscardOnly = true;
    this.backgroundTransfer?.finish();
    this.message = '';
    try {
      await upload.discard();
      if (this.active && this.upload === upload) {
        this.upload = undefined;
        this.uploadName = '';
        this.uploadScope = undefined;
        this.message = this.uploadStarted ? '已清理上传暂存。' : '';
      }
    } catch {
      if (this.active) this.message = '主机暂未确认清理上传分片，可再试一次。';
    } finally {
      if (this.active) this.uploadCleaning = false;
    }
  }

  @Builder
  private uploadPanel() {
    // 上传面板（v8 面板）：bg2 底 + 1px line + 圆角 18 + 内边距 16；标题 15/600；
    // 确认上传是 44 高主按钮，取消上传 / 重试清理是 32 高次级 chip（禁用降透明度），主次关系与
    // 页内 44 高的 actionButton 一致。
    Column({ space: SPACE.md }) {
      Text(this.uploadName).fontSize(FONT.title).fontWeight(600).fontColor(palette(this.paletteId).ink)
        .width('100%').wordBreak(WordBreak.BREAK_WORD).maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.uploadBusy && !this.uploadCleaning) {
        this.transferSupport()
        Text(this.uploadPhase === 'preparing' ? '正在准备并校验…' :
          this.uploadPhase === 'finishing' ? '主机正在核对并保存…' :
            fileSizeText(this.uploadOffset) + ' / ' + fileSizeText(this.uploadTotal))
          .fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
        if (this.uploadPhase !== 'finishing') {
          Progress({ value: this.uploadTotal ? 100 * this.uploadOffset / this.uploadTotal : 0, total: 100,
            type: ProgressType.Linear }).width('100%')
        }
      }
      this.status()
      Row({ space: SPACE.sm }) {
        if (!this.uploadDiscardOnly) {
          UiPrimaryButton({ label: this.uploadStarted ? '继续上传' : '上传到此目录', viewId: 'host_file_upload_primary',
            isEnabled: !this.uploadBusy, onTap: () => { void this.sendUpload(); } })
            .id('confirm_host_upload').layoutWeight(1)
        }
        if (this.uploadBusy && this.uploadPhase === 'uploading' && !this.uploadCleaning) {
          UiChip({ label: '暂停上传', viewId: 'host_upload_pause', onTap: () => {
            this.userPaused = true;
            this.upload?.pause();
          } })
        }
        UiChip({ label: this.uploadCleaning ? '正在清理…' : this.uploadDiscardOnly ? '重试清理' : '取消上传',
          viewId: 'host_file_upload_cancel',
          isEnabled: !this.uploadCleaning && !(this.uploadBusy && this.uploadPhase === 'finishing'),
          onTap: () => { void this.discardUpload(); } }).id('cancel_host_upload')
      }.width('100%').alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(SPACE.xl)
    .borderRadius(18)
    .backgroundColor(palette(this.paletteId).bg2)
    .border({ width: 1, color: palette(this.paletteId).line })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private transferSupport() {
    if (this.backgroundSupport !== 'idle') {
      Text(transferSupportLabel(this.backgroundSupport)).id('host_file_background').fontSize(13)
        .fontColor(palette(this.paletteId).muted).width('100%')
    }
  }

  private clearStage(): void {
    const staged = this.staged;
    this.staged = undefined;
    if (staged) void removeStaged(staged.path);
  }

  private clearPicture(): void {
    const picture = this.picture;
    this.picture = undefined;
    this.pictureSize = undefined;
    if (picture) void picture.release().catch(() => {});
  }

  private async download(): Promise<void> {
    const entry = this.selected;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (!entry || !context || this.downloading || this.exporting) return;
    if (this.staged) {
      await this.exportFile(context, entry, this.staged);
      return;
    }
    const generation = this.generation;
    const transfer = new FileDownload(this.connection);
    this.transfer = transfer;
    this.downloading = true;
    this.downloaded = 0;
    this.total = entry.size ?? 0;
    this.message = '';
    const background = this.beginBackgroundTransfer(context, 'download', () => transfer.cancel());
    let completed: StagedFile | undefined;
    try {
      completed = await transfer.stage(entry.path, context.cacheDir, (saved: number, total: number) => {
        if (this.current(generation)) {
          this.downloaded = saved;
          this.total = total;
          background.report(saved, total);
        }
      });
      if (this.current(generation)) this.staged = completed;
      else await removeStaged(completed.path);
    } catch (error) {
      if (this.current(generation)) this.message = this.error(error);
    } finally {
      this.finishBackgroundTransfer(background, completed !== undefined);
      if (this.current(generation)) {
        this.transfer = undefined;
        this.downloading = false;
      }
    }
    if (completed && this.current(generation)) {
      if (this.foreground) await this.exportFile(context, entry, completed);
      else this.message = '下载已完成，可选择保存位置。';
    }
  }

  private async exportFile(context: common.UIAbilityContext, entry: HostFileSelection, staged: StagedFile): Promise<void> {
    const generation = this.generation;
    this.exporting = true;
    this.message = '';
    try {
      const saved = await saveToDevice(context, staged, entry.name, () => this.current(generation));
      if (this.current(generation)) {
        this.message = saved ? '已保存到设备。' : '下载已完成，可重新选择保存位置。';
        if (saved) this.clearStage();
      }
    } catch {
      if (this.current(generation)) this.message = '未能保存到设备，可重新选择保存位置。';
    } finally {
      if (this.current(generation)) this.exporting = false;
      else await removeStaged(staged.path);
    }
  }

  @Builder
  private status() {
    if (this.message) {
      Text(this.message).id('host_files_status').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
    }
  }

  private deliveryDirectory(): string {
    const path = this.initialFile?.path ?? '';
    const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    if (index === 0 || (index === 2 && /^[A-Za-z]:/.test(path))) return path.slice(0, index + 1);
    return index > 0 ? path.slice(0, index) : '';
  }

  private async openDeliveryDirectory(): Promise<void> {
    if (!this.initialFile || this.loading || this.downloading || this.exporting) return;
    this.generation++;
    this.reader?.close();
    this.selected = undefined;
    this.preview = undefined;
    this.clearPicture();
    this.clearStage();
    this.message = '';
    await this.openDirectory(this.deliveryDirectory(), []);
  }

  private comparable(path: string): string {
    return this.directory?.separator === '\\' ? path.toLowerCase() : path;
  }

  private within(path: string, root: string): boolean {
    const separator = this.directory?.separator ?? '/';
    const normalized = root.endsWith('/') || root.endsWith('\\') ? root.slice(0, -1) : root;
    const target = this.comparable(path);
    const base = this.comparable(normalized);
    return target === base || target.startsWith(base + separator);
  }

  private workspaceActive(): boolean {
    const directory = this.directory;
    if (!directory || this.workspaceRoot === '') return false;
    return this.comparable(directory.path) === this.comparable(this.workspaceRoot);
  }

  // 「文件根目录 — <路径>」：优先显示当前目录所属的允许根，否则回退到当前路径。
  private rootLabel(): string {
    const directory = this.directory;
    if (!directory) return '主机默认目录';
    let best = '';
    for (const root of directory.roots) {
      if (!this.within(directory.path, root)) continue;
      if (root.length > best.length) best = root;
    }
    return best || directory.path;
  }

  private dateText(ms: number): string {
    const date = new Date(ms);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return date.getFullYear() + '-' + month + '-' + day;
  }

  private entryDescription(entry: HostFileEntry): string {
    if (entry.type === 'dir') {
      return entry.mtimeMs === undefined ? '目录' : '目录 · ' + this.dateText(entry.mtimeMs);
    }
    return '文件 · ' + fileSizeText(entry.size);
  }

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'host_files_back_icon', isEnabled: !this.exporting,
        onTap: () => this.back() }).id('host_files_back')
      Column() {
        UiPageHead({ title: this.pickingDirectory ? '选择主机目录' : this.initialFile ? '交付文件' : '文件',
          subtitle: this.pickingDirectory ? '逐级进入主机目录后选用' :
            this.onInbox ? '浏览主机文件、预览并下载到设备' : '当前连接未提供文件收件箱',
          viewId: 'host_files' }) {
          if (!this.pickingDirectory) {
            UiChip({ label: '收件箱', viewId: 'host_files_inbox_chip',
              isEnabled: !!this.onInbox && !this.downloading && !this.exporting && !this.uploadName && !this.uploadPicker,
              onTap: () => this.onInbox?.() }).id('host_files_inbox')
          }
        }
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  // 两段选择条：左「DSH 工作区」回到打开文件页时的工作目录，右「文件根目录 — 路径 ▾」展开可用目录。
  @Builder
  private scopeSegment(label: string, current: boolean, controlId: string, symbol: string, enabled: boolean,
    onTap: () => void) {
    Row({ space: 6 }) {
      Text(label).fontSize(12).fontWeight(current ? 600 : 500)
        .fontColor(current ? palette(this.paletteId).accentText : palette(this.paletteId).ink)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
      if (symbol !== '') {
        SymbolGlyph($r('sys.symbol.' + symbol)).fontSize(12)
          .fontColor([current ? palette(this.paletteId).accentText : palette(this.paletteId).muted])
      }
    }
    .layoutWeight(1).height(38).padding({ left: 12, right: 12 })
    .alignItems(VerticalAlign.Center)
    .backgroundColor(current ? palette(this.paletteId).accentSoft : Color.Transparent)
    .id(controlId)
    .enabled(enabled)
    .opacity(enabled ? 1 : 0.45)
    .onClick(onTap)
  }

  @Builder
  private scopeBar() {
    Row() {
      if (!this.pickingDirectory) {
        this.scopeSegment('DSH 工作区', this.workspaceActive(), 'host_files_scope_workspace', '',
          this.workspaceRoot !== '' && !this.loading && !this.navigationLocked(), () => {
            this.rootsVisible = false;
            void this.openDirectory(this.workspaceRoot, []);
          })
        Row().width(1).height(20).backgroundColor(palette(this.paletteId).line)
      }
      this.scopeSegment('文件根目录 — ' + this.rootLabel(), this.rootsVisible, 'host_files_roots',
        this.rootsVisible ? 'chevron_up' : 'chevron_down', !this.loading && !this.navigationLocked(),
        () => this.rootsVisible = !this.rootsVisible)
    }
    .width('100%').height(38)
    .borderRadius(10)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .clip(true)
  }

  // 路径行：‹ 返回上一级 + 当前路径（bg2 底、圆角 9、单行省略）+ 刷新。
  @Builder
  private pathRow() {
    Row({ space: 8 }) {
      UiIconButton({ symbol: 'chevron_left', viewId: 'host_files_up_icon',
        isEnabled: !!this.parent() && !this.loading && !this.navigationLocked(), onTap: () => this.up() })
        .id('host_files_up')
      Row() {
        Text(this.directory?.path ?? '主机默认目录').id('host_directory_path')
          .fontSize(12.5).fontColor(palette(this.paletteId).muted).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
      }
      .layoutWeight(1).height(34).padding({ left: 10, right: 10 })
      .borderRadius(9).backgroundColor(palette(this.paletteId).bg2)
      .alignItems(VerticalAlign.Center)
      UiIconButton({ symbol: 'arrow_clockwise', viewId: 'host_files_refresh_icon',
        isEnabled: !this.loading && !this.navigationLocked(),
        onTap: () => { void this.openDirectory(this.directory?.path ?? '', this.parents); } })
        .id('host_files_refresh')
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  private actionButton(label: string, controlId: string, enabled: boolean, onTap: () => void) {
    // 背景/描边/圆角/裁切放外层，内层 Button 透明无边框（docs/harmonyos-ui-parity.md §4.5），
    // 否则外层 clip(true) 会把 1px 描边在圆角处裁成「上边线 + 左右短线」的断框。
    Column() {
      Button(label).type(ButtonType.Normal).width('100%').height('100%')
        .fontSize(14).fontWeight(FontWeight.Medium)
        .fontColor(palette(this.paletteId).accentText)
        .backgroundColor(Color.Transparent)
        .enabled(enabled)
        .id(controlId)
        .onClick(onTap)
    }
    .width('100%')
    .height(44)
    .backgroundColor(palette(this.paletteId).surface)
    .border({ width: 1, color: palette(this.paletteId).line })
    .borderRadius(12)
    .clip(true)
    .opacity(enabled ? 1 : 0.45)
  }

  // 按钮行：两个同宽 44 高 / 圆角 12 的 chip。普通模式「工作区目录 / 上传」，
  // 目录选用模式只保留「选用此目录」（这是工作区管理页发起的另一条流程）。
  @Builder
  private actionRow() {
    if (this.pickingDirectory) {
      UiPrimaryButton({ label: '选用此目录', viewId: 'host_files_choose_directory', isEnabled: !this.loading,
        onTap: () => { if (this.directory) this.onChooseDirectory(this.directory.path); } })
        .id('choose_workspace_directory').width('100%')
    } else {
      Row({ space: 10 }) {
        Column() {
          this.actionButton('工作区目录', 'host_files_workspace',
            this.workspaceRoot !== '' && !this.loading && !this.navigationLocked(), () => {
              this.rootsVisible = false;
              void this.openDirectory(this.workspaceRoot, []);
            })
        }.layoutWeight(1)
        Column() {
          this.actionButton('上传', 'pick_host_upload', !this.loading && !this.navigationLocked(),
            () => { void this.pickUpload(); })
        }.layoutWeight(1)
      }.width('100%')
    }
  }

  @Builder
  private folder() {
    if (this.directory) {
      this.scopeBar()
      this.pathRow()
      if (this.uploadName) {
        this.uploadPanel()
      } else {
        this.actionRow()
        if (this.onCreateWorkspace && !this.pickingDirectory && !this.rootsVisible) {
          UiChip({ label: '在此新建工作区', viewId: 'host_files_new_workspace',
            isEnabled: !this.loading && !this.navigationLocked() && !this.downloading && !this.exporting,
            onTap: () => { if (this.directory && !this.navigationLocked()) this.onCreateWorkspace?.(this.directory.path); } })
        }
        this.status()
        if (this.loading) {
          Text('正在读取目录…').fontSize(13).fontColor(palette(this.paletteId).muted)
        } else if (this.rootsVisible) {
          this.rootList()
        } else {
          Refresh({ refreshing: $$this.pulling }) {
            Column() {
              this.entryList()
            }.height('100%').width('100%')
          }.width('100%').layoutWeight(1).onRefreshing(() => {
            void this.openDirectory(this.directory?.path ?? '', this.parents).finally(() => { this.pulling = false; });
          })
        }
      }
    } else {
      this.status()
      if (this.loading) {
        Text('正在读取目录…').fontSize(13).fontColor(palette(this.paletteId).muted)
      } else {
        Column({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(26)
            .fontColor([palette(this.paletteId).muted])
          Text('无法读取主机目录').fontSize(15).fontWeight(600)
            .fontColor(palette(this.paletteId).ink).textAlign(TextAlign.Center).maxLines(2)
          UiChip({ label: '重试', viewId: 'host_files_retry', onTap: () => { void this.openDirectory('', []); } })
        }
        .width('100%').layoutWeight(1).padding(24)
        .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
      }
    }
  }

  // 一个分组容器 + 若干行：目录/文件图标、名称、`目录 · 日期` 或 `文件 · 大小`、尾部 ›。
  // 长文件名在文件名行放宽到 2–4 行（随系统字体缩放），空目录给居中空态而不是一条左对齐小字。
  @Builder
  private entryList() {
    if (this.directory) {
      if (!this.directory.entries.some(entry => !this.pickingDirectory || entry.type === 'dir')) {
        Column({ space: 8 }) {
          SymbolGlyph($r('sys.symbol.folder')).fontSize(26)
            .fontColor([palette(this.paletteId).muted])
          Text(this.pickingDirectory ? '没有子目录。' : '此目录为空。').fontSize(14)
            .fontColor(palette(this.paletteId).muted).textAlign(TextAlign.Center).maxLines(2)
          Text(this.pickingDirectory ? '可以返回上一级选择当前目录。' : '可上传文件，或返回上一级目录。')
            .fontSize(FONT.meta).fontColor(palette(this.paletteId).muted)
            .textAlign(TextAlign.Center).maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: 320 })
        }
        .width('100%').layoutWeight(1).padding(24)
        .justifyContent(FlexAlign.Center).alignItems(HorizontalAlign.Center)
        .id('host_files_empty')
      } else {
        // 文件列表仍用 List 承载（目录可能上千项，保留虚拟化），但视觉令牌与磨砂 UiGroup 一致：
        // 77% panelGlass + backdropBlur（只模糊背景，透出立绘）+ line + 圆角 16 + clip。
        List() {
          ForEach(this.directory.entries.filter(entry => !this.pickingDirectory || entry.type === 'dir'),
            (entry: HostFileEntry, index: number) => {
              ListItem() {
                UiRow({ controlId: 'host_file_row_' + index, title: entry.name,
                  description: this.entryDescription(entry),
                  symbol: entry.type === 'dir' ? 'folder' : 'doc_text', first: index === 0,
                  titleLines: fileTitleLines(this.fontScale), titleBreakAll: true,
                  onTap: () => { void this.openEntry(entry); } })
              }
            }, (entry: HostFileEntry) => entry.path + ':' + entry.type + ':' + entry.size + ':' + (entry.mtimeMs ?? ''))
        }
        .width('100%').layoutWeight(1)
        .borderRadius(16)
        .backgroundColor(palette(this.paletteId).panelGlass)
        .backdropBlur(PANEL_BLUR_RADIUS)
        .border({ width: 1, color: palette(this.paletteId).line })
        .clip(true)
        .scrollBar(BarState.Off)
      }
    }
  }

  @Builder
  private rootList() {
    if (this.directory) {
      UiGroupHead({ title: '可用目录', viewId: 'host_files_roots_head' })
      UiGroup({ viewId: 'host_files_roots_group' }) {
        ForEach(this.directory.roots, (root: string, index: number) => {
          UiRow({ controlId: 'host_files_root_' + index, title: root, description: '主机允许浏览的目录',
            symbol: 'externaldrive', first: index === 0, titleLines: 2, titleBreakAll: true,
            onTap: () => { void this.openDirectory(root, []); } })
        }, (root: string) => root)
      }
    }
  }

  @Builder
  private file() {
    if (this.selected) {
      Text(this.selected.name).fontSize(19).fontWeight(700).fontColor(palette(this.paletteId).ink)
        .id('host_file_name').wordBreak(WordBreak.BREAK_WORD).maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .copyOption(CopyOptions.LocalDevice).width('100%')
      if (this.initialFile) {
        Row({ space: 8 }) {
          Text('主机上的当前版本').fontSize(13).fontColor(palette(this.paletteId).muted)
          UiChip({ label: '打开交付目录', viewId: 'host_file_delivery_directory',
            isEnabled: !this.loading && !this.downloading && !this.exporting,
            onTap: () => { void this.openDeliveryDirectory(); } })
        }.width('100%')
      }
      if (this.selected.size !== undefined || this.preview || this.staged || this.pictureSize !== undefined) {
        Text(fileSizeText(this.selected.size ?? this.preview?.size ?? this.staged?.size ?? this.pictureSize ?? 0))
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
      Row({ space: 8 }) {
        UiPrimaryButton({ label: this.exporting ? '正在保存…' : this.staged ? '选择保存位置' : this.downloading ? '正在下载…' : '下载到设备',
          viewId: 'host_file_download_primary', isEnabled: !this.downloading && !this.exporting,
          onTap: () => { void this.download(); } }).id('host_file_download')
        if (this.downloading) {
          UiChip({ label: '取消下载', viewId: 'host_file_cancel_download',
            onTap: () => this.transfer?.cancel() }).id('cancel_host_download')
        }
      }.width('100%')
      if (this.downloading) {
        this.transferSupport()
        Progress({ value: this.total ? 100 * this.downloaded / this.total : 0, total: 100, type: ProgressType.Linear })
          .width('100%')
        Text(fileSizeText(this.downloaded) + ' / ' + fileSizeText(this.total))
          .fontSize(13).fontColor(palette(this.paletteId).muted).width('100%')
      }
      this.status()
      if (this.loading) {
        Text('正在读取预览…').fontSize(14).fontColor(palette(this.paletteId).muted)
      } else if (this.picture) {
        Image(this.picture).id('host_delivery_image').accessibilityText(this.selected.name)
          .width('100%').layoutWeight(1).objectFit(ImageFit.Contain)
      } else if (this.preview) {
        Scroll() {
          Column() {
            if (!this.preview.content) {
              Text('文件为空。').fontSize(14).fontColor(palette(this.paletteId).muted).width('100%')
            } else if (this.preview.extension === '.md' || this.preview.extension === '.markdown') {
              MarkdownView({ source: this.preview.content, viewId: 'host_file_preview' })
            } else {
              Text(this.preview.content).id('host_file_preview').fontSize(14).fontFamily('monospace')
                .fontColor(palette(this.paletteId).ink).width('100%').wordBreak(WordBreak.BREAK_ALL)
                .copyOption(CopyOptions.LocalDevice).textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE)
            }
          }.width('100%').padding(10).borderRadius(8).backgroundColor(palette(this.paletteId).codeBg)
        }.width('100%').layoutWeight(1).align(Alignment.Top)
      }
    }
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      if (this.selected) {
        this.file()
      } else {
        this.folder()
      }
    }.width('100%').height('100%').constraintSize({ maxWidth: this.metrics().contentMaxWidth })
      .alignItems(HorizontalAlign.Start)
      .padding({ left: this.metrics().pagePadding, right: this.metrics().pagePadding, top: 12, bottom: 8 })
      .onSizeChange((_previous: SizeOptions, current: SizeOptions) => {
        this.syncViewport(Number(current.width), Number(current.height));
      })
  }
}
