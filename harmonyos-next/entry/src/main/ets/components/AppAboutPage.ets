import { bundleManager, common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import type { Connection } from '../services/ConnectionStore';
import { Gateway } from '../services/Gateway';
import { InstalledApp, PROJECT_RELEASES, ReleaseStatus, harmonyReleaseStatus, releaseStatusText } from '../services/AppRelease';
import { copyDeviceText } from '../services/Clipboard';
import { PALETTE_KEY, palette } from '../services/Appearance';
import { UiChip, UiGroup, UiGroupHead, UiIconButton, UiPageHead, UiPrimaryButton, UiRow } from './UiKit';

// 关于页：页头 + 版本分组 + 本地数据分组 + 更新分组，版式对齐 Android 新版「分组标题 + 一张容器 + 行」。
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

  @Builder
  private header() {
    Row({ space: 10 }) {
      UiIconButton({ label: '←', viewId: 'app_about_back', onTap: this.onExit }).id('close_app_about')
      Column() {
        UiPageHead({ title: '关于', subtitle: '版本、发布与本地数据', viewId: 'app_about' })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
    }.width('100%').alignItems(VerticalAlign.Center)
  }

  @Builder
  private versionGroup() {
    Column() {
      UiGroupHead({ title: '版本', viewId: 'app_about_version_head' })
      UiGroup({ viewId: 'app_about_version_group', translucent: true }) {
        if (this.installed) {
          UiRow({ controlId: 'app_about_installed_version', title: '鸿蒙客户端', symbol: 'info_circle',
            first: true }) {
            Text(this.installed?.version ?? '').id('installed_app_version').fontSize(13)
              .fontColor(palette(this.paletteId).muted).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          UiRow({ controlId: 'app_about_installed_build', title: '版本码与系统 API', symbol: 'doc_text',
            first: false }) {
            Text((this.installed?.versionCode ?? '') + ' · API ' + (this.installed?.apiLevel ?? ''))
              .id('installed_app_build').fontSize(13).fontColor(palette(this.paletteId).muted).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private localDataGroup() {
    Column() {
      UiGroupHead({ title: '本地数据', viewId: 'app_about_local' })
      UiGroup({ viewId: 'app_about_cache', translucent: true }) {
        UiRow({ controlId: 'open_cache_cleanup', title: '缓存与历史数据',
          description: '查看并清理本机的图片、历史与临时缓存。', symbol: 'externaldrive', first: true,
          onTap: this.onOpenCache })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private updateActions() {
    Flex({ wrap: FlexWrap.Wrap }) {
      UiChip({ label: '查看此版本发布页', viewId: 'about_release_page',
        onTap: () => { void this.openRelease(this.result?.release?.releaseUrl ?? ''); } })
        .id('open_harmonyos_version_release').margin(4)
      if (this.result?.release?.sha256) {
        UiChip({ label: '复制 SHA-256', viewId: 'about_copy_sha',
          onTap: () => { void this.copyChecksum(); } }).id('copy_harmonyos_release_sha').margin(4)
      }
      UiChip({ label: '项目发布页', viewId: 'about_project_releases',
        onTap: () => { void this.openRelease(PROJECT_RELEASES); } }).id('open_project_releases').margin(4)
    }.width('100%')
  }

  @Builder
  private updateGroup() {
    Column({ space: 8 }) {
      UiGroupHead({ title: '更新', viewId: 'app_about_update' })
      UiPrimaryButton({ label: this.checking ? '检查中…' : '检查鸿蒙更新', viewId: 'app_about_check',
        isEnabled: !!this.installed && !!this.connection && !this.checking,
        onTap: () => { void this.checkUpdates(); } }).id('check_harmonyos_update').width('100%')
      if (!this.connection) {
        Text('连接主机后可读取发布清单。').fontSize(12).fontColor(palette(this.paletteId).muted)
      }
      if (this.status) {
        Text(this.status).id('harmonyos_update_status').fontSize(13)
          .fontColor(palette(this.paletteId).ink).width('100%')
      }
      if (this.result?.state === 'available' && this.result.release) {
        UiGroup({ viewId: 'app_about_release', translucent: true }) {
          Column({ space: 8 }) {
            Text(this.result.release.notes).fontSize(13).fontColor(palette(this.paletteId).ink).width('100%')
            Text(this.result.release.assetName).fontSize(11)
              .fontColor(palette(this.paletteId).muted).width('100%')
            this.updateActions()
          }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 14, right: 14, top: 12, bottom: 12 })
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        this.header()
        this.versionGroup()
        this.localDataGroup()
        this.updateGroup()
      }.width('100%').constraintSize({ maxWidth: 680 })
        .padding({ left: 16, right: 16, top: 12, bottom: 24 })
        .alignItems(HorizontalAlign.Start)
    }.width('100%').height('100%').align(Alignment.Top).id('app_about_page')
  }
}
