import { UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { PAIRING_LINK_KEY } from '../services/ConnectionStore';
import { PENDING_NOTICE_ACTION, PENDING_NOTICE_KEY, PENDING_NOTICE_PARAM, TASK_NOTICE_ACTION, TASK_NOTICE_KEY,
  parsePendingNotice, parseTaskNotice } from '../services/PendingNoticeTarget';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want): void {
    this.receiveLink(want);
  }

  onNewWant(want: Want): void {
    this.receiveLink(want);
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

  onWindowStageCreate(stage: window.WindowStage): void {
    stage.loadContent('pages/Index');
  }
}
