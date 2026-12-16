import { fileIo } from '@kit.CoreFileKit';
import { DIAGNOSTIC_MAX_BYTES, DiagnosticRecord, deviceDiagnostics } from './Diagnostics';

// Only the UI process opens this journal. Coalesce ordinary writes; a failure or page hide
// checkpoints immediately. No asynchronous file operation can finish after a clear.
class DiagnosticJournal {
  private path: string = '';
  private pending: number = -1;
  available: boolean = false;

  open(directory: string): void {
    if (this.path || !directory) return;
    this.path = directory + '/connection-diagnostics-v1.json';
    let rows: DiagnosticRecord[] = [];
    try {
      if (fileIo.statSync(this.path).size <= DIAGNOSTIC_MAX_BYTES) {
        const parsed = JSON.parse(fileIo.readTextSync(this.path)) as DiagnosticRecord[];
        if (Array.isArray(parsed)) rows = parsed;
      }
    } catch {
      // Missing, malformed and unavailable caches never prevent connection.
    }
    deviceDiagnostics.restore(rows, critical => {
      if (critical) this.flush();
      else if (this.pending < 0) this.pending = setTimeout(() => this.flush(), 1000);
    });
    this.flush();
  }

  private cancel(): void {
    if (this.pending >= 0) clearTimeout(this.pending);
    this.pending = -1;
  }

  clear(): boolean {
    this.cancel();
    deviceDiagnostics.reset();
    if (!this.path) return false;
    try {
      if (fileIo.accessSync(this.path)) fileIo.unlinkSync(this.path);
      this.available = true;
      return true;
    } catch {
      this.available = false;
      return false;
    }
  }

  flush(): void {
    this.cancel();
    if (!this.path) return;
    try {
      const rows = deviceDiagnostics.rows();
      if (!rows.length) {
        if (fileIo.accessSync(this.path)) fileIo.unlinkSync(this.path);
      } else {
        const text = JSON.stringify(rows);
        // All allowed record fields are ASCII.
        if (text.length > DIAGNOSTIC_MAX_BYTES) throw new Error('size');
        const file = fileIo.openSync(this.path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        try {
          if (fileIo.writeSync(file.fd, text) !== text.length) throw new Error('short write');
        } finally {
          fileIo.closeSync(file);
        }
      }
      this.available = true;
    } catch {
      this.available = false;
    }
  }
}

export const diagnosticJournal = new DiagnosticJournal();
