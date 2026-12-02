import { UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { PAIRING_LINK_KEY } from '../services/ConnectionStore';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want): void {
    this.receiveLink(want);
  }

  onNewWant(want: Want): void {
    this.receiveLink(want);
  }

  private receiveLink(want: Want): void {
    if (want.uri && /^dshremote:\/\/pair\?/i.test(want.uri) && want.uri.length <= 16384) {
      AppStorage.setOrCreate(PAIRING_LINK_KEY, want.uri);
    }
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    stage.loadContent('pages/Index');
  }
}
