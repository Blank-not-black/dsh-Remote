import { WorkSchedulerExtensionAbility, workScheduler } from '@kit.BackgroundTasksKit';
import { BACKGROUND_POLL_ID, BackgroundPollRun } from '../services/BackgroundPolling';

/**
 * System WorkScheduler entry point. One wake-up runs exactly one background
 * check; the deferred task is released as soon as it finishes. The system may
 * stop the task after roughly two minutes and then call `onWorkStop`, which
 * cancels the in-flight request.
 */
export default class BackgroundPollingAbility extends WorkSchedulerExtensionAbility {
  private run?: BackgroundPollRun;

  onWorkStart(work: workScheduler.WorkInfo): void {
    if (work.workId !== BACKGROUND_POLL_ID) return;
    if (this.run) {
      try {
        workScheduler.stopWork(work, false);
      } catch {
      }
      return;
    }
    const run = new BackgroundPollRun();
    this.run = run;
    run.poll(this.context).catch((): void => {
    }).finally((): void => {
      if (this.run !== run) return;
      this.run = undefined;
      try {
        workScheduler.stopWork(work, false);
      } catch {
      }
    });
  }

  onWorkStop(work: workScheduler.WorkInfo): void {
    if (work.workId !== BACKGROUND_POLL_ID) return;
    const run = this.run;
    this.run = undefined;
    if (run) run.cancel();
  }
}
