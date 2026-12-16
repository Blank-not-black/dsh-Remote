import { UIAbility, Want } from '@kit.AbilityKit';
import { ThemeControl, window } from '@kit.ArkUI';
import { PAIRING_LINK_KEY } from '../services/ConnectionStore';
import { PALETTE_KEY, appearanceTheme } from '../services/Appearance';
import { AppearanceStore } from '../services/AppearanceStore';
import { markBackgroundVisibility } from '../services/BackgroundPolling';
import { PENDING_NOTICE_ACTION, PENDING_NOTICE_KEY, PENDING_NOTICE_PARAM, TASK_NOTICE_ACTION, TASK_NOTICE_KEY,
  parsePendingNotice, parseTaskNotice } from '../services/PendingNoticeTarget';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want): void {
    this.receiveLink(want);
  }

  /**
   * Window-level foreground/background marks. `pages/Index.ets` also marks page
   * show/hide; both write the same visibility file, so the background extension
   * sees the freshest state whichever callback fires last.
   */
  onForeground(): void {
    markBackgroundVisibility(this.context, true);
  }

  onBackground(): void {
    markBackgroundVisibility(this.context, false);
  }

  onNewWant(want: Want): void {
    this.receiveLink(want);
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    this.openStage(stage);
  }

  /**
   * 系统组件的默认样式（未显式设色的按钮、开关等）跟随皮肤主色。
   * ThemeControl 需要在首帧创建前设置才会作用于整套控件，所以必须在 loadContent 之前完成；
   * 读取偏好失败时保持系统默认主题，不阻塞启动。
   */
  private async openStage(stage: window.WindowStage): Promise<void> {
    try {
      const id = await new AppearanceStore(this.context).load();
      ThemeControl.setDefaultTheme(appearanceTheme(id));
      AppStorage.setOrCreate(PALETTE_KEY, id);
    } catch (_error) {
    }
    stage.loadContent('pages/Index');
  }

  private receiveLink(want: Want): void {
    if (want.action === TASK_NOTICE_ACTION) {
      const value = want.parameters?.[PENDING_NOTICE_PARAM];
      if (typeof value === 'string' && parseTaskNotice(value)) AppStorage.setOrCreate(TASK_NOTICE_KEY, value);
      return;
    }
    if (want.action === PENDING_NOTICE_ACTION) {
      const value = want.parameters?.[PENDING_NOTICE_PARAM];
      if (typeof value === 'string' && parsePendingNotice(value)) AppStorage.setOrCreate(PENDING_NOTICE_KEY, value);
      return;
    }
    if (want.uri && /^dshremote:\/\/pair\?/i.test(want.uri) && want.uri.length <= 16384) {
      AppStorage.setOrCreate(PAIRING_LINK_KEY, want.uri);
    }
  }
}
