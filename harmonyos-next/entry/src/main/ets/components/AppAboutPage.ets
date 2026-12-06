import { bundleManager, common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import type { Connection } from '../services/ConnectionStore';
import { Gateway } from '../services/Gateway';
import { InstalledApp, PROJECT_RELEASES, ReleaseStatus, harmonyReleaseStatus, releaseStatusText } from '../services/AppRelease';
import { copyDeviceText } from '../services/Clipboard';
import { PALETTE_KEY, palette } from '../services/Appearance';

@Component
export struct AppAboutPage {
  @StorageProp(PALETTE_KEY) private paletteId: string = '';
  @Prop connection?: Connection = undefined;
  onExit: () => void = () => {};
  onOpenCache: () => void = () => {};
  @State private installed?: InstalledApp = undefined;
  @State private checking: boolean = false;
  @State private result?: ReleaseStatus = undefined;
  @State private status: string = '';
  private reader?: Gateway;
  private open: boolean = false;

  aboutToAppear(): void {
    this.open = true;
    try {
      const bundle = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
      this.installed = { bundleName: bundle.name, version: bundle.versionName, versionCode: bundle.versionCode,
        apiLevel: deviceInfo.sdkApiVersion };
    } catch (_error) {
      this.status = '无法读取此设备上的应用版本。';
    }
  }

  aboutToDisappear(): void {
    this.open = false;
    this.reader?.close();
    this.reader = undefined;
  }

  private async checkUpdates(): Promise<void> {
    const connection = this.connection;
    const app = this.installed;
    if (!this.open || this.checking || !connection || !app) return;
    this.result = undefined;
    this.status = '';
    this.checking = true;
    const reader = new Gateway(connection);
    this.reader = reader;
    try {
      const catalog = await reader.appReleaseCatalog(app.version);
      if (!this.open || this.reader !== reader) return;
      const result = harmonyReleaseStatus(catalog, app);
      this.result = result;
      this.status = releaseStatusText(result);
    } catch (_error) {
      if (this.open && this.reader === reader) this.status = '无法读取当前网关的发布清单，请稍后重试。';
    } finally {
      reader.close();
      if (this.reader === reader) {
        this.reader = undefined;
        this.checking = false;
      }
    }
  }

  private async openRelease(address: string): Promise<void> {
    if (!this.open || !address) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    try {
      await context?.startAbility({ action: 'ohos.want.action.viewData', entities: ['entity.system.browsable'],
        uri: address });
    } catch (_error) {
      if (this.open) this.getUIContext().getPromptAction().showToast({ message: '无法打开项目发布页。' });
    }
  }

  private async copyChecksum(): Promise<void> {
    const checksum = this.result?.release?.sha256;
    if (!checksum) return;
    try {
      await copyDeviceText(checksum);
      if (this.open) this.getUIContext().getPromptAction().showToast({ message: 'SHA-256 已复制。' });
    } catch (_error) {
      if (this.open) this.getUIContext().getPromptAction().showToast({ message: '无法复制 SHA-256。' });
    }
  }

  build() {
    Scroll() {
      Column({ space: 16 }) {
        Row({ space: 12 }) {
          Button('返回').id('close_app_about').type(ButtonType.Normal).onClick(this.onExit)
          Text('关于 DSH Remote').fontSize(24).fontWeight(FontWeight.Bold).fontColor(palette(this.paletteId).ink)
        }.width('100%')
        if (this.installed) {
          Column({ space: 8 }) {
            Text('鸿蒙客户端 ' + this.installed.version).id('installed_app_version')
              .fontSize(18).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink)
            Text('版本码 ' + this.installed.versionCode + ' · 系统 API ' + this.installed.apiLevel)
              .id('installed_app_build').fontSize(14).fontColor(palette(this.paletteId).muted)
          }.width('100%').padding(14).alignItems(HorizontalAlign.Start)
            .backgroundColor(palette(this.paletteId).surface).borderRadius(12)
        }
        Column({ space: 8 }) {
          Text('本地数据').fontSize(18).fontWeight(FontWeight.Medium).fontColor(palette(this.paletteId).ink).width('100%')
          Text('查看并清理本机的图片、历史与临时缓存。').fontSize(13)
            .fontColor(palette(this.paletteId).muted).width('100%')
          Button('本地数据').id('open_cache_cleanup').type(ButtonType.Normal).onClick(this.onOpenCache)
        }.width('100%').padding(14).alignItems(HorizontalAlign.Start)
          .backgroundColor(palette(this.paletteId).surface).borderRadius(12)
        Button(this.checking ? '检查中…' : '检查鸿蒙更新').id('check_harmonyos_update')
          .enabled(!!this.installed && !!this.connection && !this.checking).onClick(() => { void this.checkUpdates(); })
        if (!this.connection) {
          Text('连接主机后可读取发布清单。').fontSize(14).fontColor(palette(this.paletteId).muted)
        }
        if (this.status) Text(this.status).id('harmonyos_update_status').fontSize(15).fontColor(palette(this.paletteId).ink)
        if (this.result?.state === 'available' && this.result.release) {
          Text(this.result.release.notes).fontSize(15).fontColor(palette(this.paletteId).ink)
          Text(this.result.release.assetName).fontSize(14).fontColor(palette(this.paletteId).muted)
          Button('查看此版本发布页').id('open_harmonyos_version_release').type(ButtonType.Normal)
            .onClick(() => { void this.openRelease(this.result?.release?.releaseUrl ?? ''); })
          if (this.result.release.sha256) {
            Button('复制 SHA-256').id('copy_harmonyos_release_sha').type(ButtonType.Normal)
              .onClick(() => { void this.copyChecksum(); })
          }
        }
        Button('项目发布页').id('open_project_releases').type(ButtonType.Normal)
          .onClick(() => { void this.openRelease(PROJECT_RELEASES); })
      }.width('100%').constraintSize({ maxWidth: 680 }).padding(16).alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('app_about_page')
  }
}
