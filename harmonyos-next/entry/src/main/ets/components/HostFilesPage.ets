import { common } from '@kit.AbilityKit';
import { fileUri, picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { Connection } from '../services/ConnectionStore';
import { Gateway, GatewayError } from '../services/Gateway';
import { FileDownload, StagedFile, removeStaged, saveToDevice } from '../services/FileDownload';
import { FileUpload, UploadPhase } from '../services/FileUpload';
import { HostDirectory, HostFileEntry, HostFileLink, HostFileSelection, HostPreview, boundedParent,
  fileSizeText } from '../services/HostFiles';
import { MarkdownView } from './MarkdownView';
import { previewImageBytes } from '../services/ChatImages';
import { BackgroundFileTransfer, FileTransferKind, FileTransferSupport, transferSupportLabel } from '../services/BackgroundFileTransfer';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiIconButton, UiPageHead, UiPrimaryButton } from './UiKit';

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
  private backgroundTransfer?: BackgroundFileTransfer;
  private generation: number = 0;

  aboutToAppear(): void {
    this.active = true;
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

  private error(error: Object): string {
    return error instanceof GatewayError ? error.message : '文件操作失败，请重试。';
  }

  private async openDirectory(path: string, parents: string[], fallback: boolean = false): Promise<void> {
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
    if (this.loading) return;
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
      this.upload = new FileUpload(this.connection, directory.path, name, uris[0], context.cacheDir);
      this.uploadName = name;
      this.uploadStarted = false;
      this.uploadDiscardOnly = false;
    } catch {
      if (this.current(generation)) this.message = '未能读取所选文件。';
    } finally {
      if (this.current(generation)) this.uploadPicker = false;
    }
  }

  private async sendUpload(): Promise<void> {
    const upload = this.upload;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    if (!upload || !context || this.uploadBusy || this.uploadCleaning || this.uploadDiscardOnly) return;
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
        this.upload = undefined;
        this.uploadName = '';
        const refresh = this.openDirectory(upload.directory, this.parents);
        this.message = '已上传并核对文件。';
        await refresh;
      }
    } catch (error) {
      if (this.active && this.upload === upload && !this.uploadCleaning) this.message = this.error(error);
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
    Text(this.uploadName).fontSize(18).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
      .wordBreak(WordBreak.BREAK_WORD)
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
    Row({ space: 8 }) {
      if (!this.uploadDiscardOnly) {
        Button(this.uploadStarted ? '继续上传' : '上传到此目录').id('confirm_host_upload')
          .backgroundColor(palette(this.paletteId).accent).enabled(!this.uploadBusy).onClick(() => { void this.sendUpload(); })
      }
      Button(this.uploadCleaning ? '正在清理…' : this.uploadDiscardOnly ? '重试清理' : '取消上传')
        .id('cancel_host_upload').type(ButtonType.Normal)
        .enabled(!this.uploadCleaning && !(this.uploadBusy && this.uploadPhase === 'finishing'))
        .onClick(() => { void this.discardUpload(); })
    }.width('100%')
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

  @Builder
  private folder() {
    if (this.directory) {
      Text(this.directory.path).id('host_directory_path').fontSize(14).fontColor(palette(this.paletteId).muted)
        .wordBreak(WordBreak.BREAK_ALL).width('100%')
      if (this.uploadName) {
        this.uploadPanel()
      } else {
        this.directoryList()
      }
    } else {
      this.status()
      if (this.loading) {
        Text('正在读取目录…').fontSize(14).fontColor(palette(this.paletteId).muted)
      } else {
        Button('重试').type(ButtonType.Normal).onClick(() => { void this.openDirectory('', []); })
      }
    }
  }

  @Builder
  private directoryList() {
    if (this.directory) {
      Row({ space: 8 }) {
        if (this.parent()) {
          UiChip({ label: '上一级', viewId: 'host_files_up_chip', isEnabled: !this.loading,
            onTap: () => this.up() }).id('host_files_up')
        }
        if (this.directory.roots.length) {
          UiChip({ label: this.rootsVisible ? '目录内容' : '可用目录', viewId: 'host_files_roots_chip',
            isEnabled: !this.loading, onTap: () => this.rootsVisible = !this.rootsVisible }).id('host_files_roots')
        }
        UiChip({ label: '刷新', viewId: 'host_files_refresh_chip', isEnabled: !this.loading,
          onTap: () => { void this.openDirectory(this.directory?.path ?? '', this.parents); } })
          .id('host_files_refresh')
      }.width('100%')
      if (!this.rootsVisible && this.pickingDirectory) {
        UiPrimaryButton({ label: '选用此目录', viewId: 'host_files_choose_directory', isEnabled: !this.loading,
          onTap: () => { if (this.directory) this.onChooseDirectory(this.directory.path); } })
          .id('choose_workspace_directory').width('100%')
      } else if (!this.rootsVisible) {
        UiChip({ label: '选择上传文件', viewId: 'host_files_pick_upload',
          isEnabled: !this.loading && !this.uploadPicker, onTap: () => { void this.pickUpload(); } })
          .id('pick_host_upload')
      }
      this.status()
      if (this.loading) {
        Text('正在读取目录…').fontSize(14).fontColor(palette(this.paletteId).muted)
      } else if (this.rootsVisible) {
        List({ space: 8 }) {
          ForEach(this.directory.roots, (root: string) => {
            ListItem() {
              Button(root).type(ButtonType.Normal).width('100%').onClick(() => { void this.openDirectory(root, []); })
            }
          }, (root: string) => root)
        }.layoutWeight(1).width('100%')
      } else {
        if (!this.directory.entries.some(entry => !this.pickingDirectory || entry.type === 'dir')) {
          Text(this.pickingDirectory ? '没有子目录。' : '此目录为空。').fontSize(14).fontColor(palette(this.paletteId).muted)
        }
        List({ space: 8 }) {
          ForEach(this.directory.entries.filter(entry => !this.pickingDirectory || entry.type === 'dir'), (entry: HostFileEntry) => {
            ListItem() {
              Row({ space: 12 }) {
                Text(entry.name).fontSize(15).fontWeight(600).fontColor(palette(this.paletteId).ink)
                  .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(entry.type === 'dir' ? '目录 ›' : fileSizeText(entry.size))
                  .fontSize(13).fontColor(palette(this.paletteId).muted)
              }.width('100%').padding({ left: 13, right: 13, top: 12, bottom: 12 }).borderRadius(palette(this.paletteId).radius).backgroundColor(palette(this.paletteId).surface)
                .border({ width: 1, color: palette(this.paletteId).line })
                .onClick(() => { void this.openEntry(entry); })
            }
          }, (entry: HostFileEntry) => entry.path + ':' + entry.type + ':' + entry.size + ':' + (entry.mtimeMs ?? ''))
        }.layoutWeight(1).width('100%')
      }
    }
  }

  @Builder
  private file() {
    if (this.selected) {
      Text(this.selected.name).fontSize(19).fontWeight(700).fontColor(palette(this.paletteId).ink)
        .id('host_file_name').wordBreak(WordBreak.BREAK_WORD).width('100%')
      if (this.initialFile) {
        Text('主机上的当前版本').fontSize(13).fontColor(palette(this.paletteId).muted)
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

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'host_files_back_icon', isEnabled: !this.exporting,
        onTap: () => this.back() }).id('host_files_back')
      Column() {
        UiPageHead({ title: this.pickingDirectory ? '选择主机目录' : this.initialFile ? '交付文件' : '主机文件',
          subtitle: '浏览主机文件、预览并下载到设备', viewId: 'host_files' })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  build() {
    Column({ space: 10 }) {
      this.header()
      if (this.selected) {
        this.file()
      } else {
        this.folder()
      }
    }.width('100%').height('100%').constraintSize({ maxWidth: 760 }).alignItems(HorizontalAlign.Start)
      .padding({ left: 16, right: 16, top: 12, bottom: 8 })
  }
}
