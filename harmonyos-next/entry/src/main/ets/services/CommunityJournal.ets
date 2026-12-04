import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { Announcement, CommunityHistory, HISTORY_BYTES, VoteReceipt, readAnnouncements } from './Community';

export class CommunityJournal {
  private readonly path: string;

  constructor(directory: string, hostId: string) {
    this.path = directory + '/community-' + encodeURIComponent(hostId) + '.json';
  }

  read(): CommunityHistory {
    try {
      if (fileIo.statSync(this.path).size > HISTORY_BYTES) return this.empty();
      const value = JSON.parse(fileIo.readTextSync(this.path)) as CommunityHistory;
      return {
        history: readAnnouncements(value.history, Date.now(), '', true),
        seen: Array.isArray(value.seen) ? value.seen.filter(id => typeof id === 'string' && id.length <= 120).slice(-300) : [],
        votes: Array.isArray(value.votes) ? value.votes.filter(vote => vote && typeof vote.key === 'string' &&
          vote.key.length <= 1500 && (vote.state === 'sent' || vote.state === 'unknown') &&
          (vote.optionId === undefined || (typeof vote.optionId === 'string' && vote.optionId.length <= 120))).slice(-300) : []
      };
    } catch (_error) {
      return this.empty();
    }
  }

  write(history: Announcement[], seen: string[], votes: VoteReceipt[]): void {
    // Reserve four UTF-8 bytes per code unit before writing the journal.
    const value: CommunityHistory = { history: [], seen: seen.slice(-300), votes: votes.slice(-300) };
    let length = JSON.stringify(value).length;
    for (const item of history) {
      length += JSON.stringify(item).length + 1;
      if (length > HISTORY_BYTES / 4) break;
      value.history.push(item);
    }
    const pending = this.path + '.pending';
    const file = fileIo.openSync(pending, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const bytes = new util.TextEncoder().encodeInto(JSON.stringify(value));
      if (fileIo.writeSync(file.fd, bytes.buffer as ArrayBuffer) !== bytes.byteLength) {
        throw new Error('公告记录未完整写入。');
      }
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(pending, this.path);
  }

  clear(): void {
    for (const path of [this.path, this.path + '.pending']) {
      try { fileIo.unlinkSync(path); } catch (_error) {}
    }
  }

  private empty(): CommunityHistory {
    return { history: [], seen: [], votes: [] };
  }
}
