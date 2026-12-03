const HEADER_BYTES = 32768;
const LINE_BYTES = 8192;
const CHUNK_LINE_BYTES = 1024;
const STREAM_BYTES = 64 * 1024;
const FIELD = /^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/;

export interface RelayHttpHead {
  status: number;
  headers: Record<string, string>;
}

export interface RelayHttpResponse extends RelayHttpHead {
  body: ArrayBuffer;
}

function invalidResponse(): Error {
  return new Error('加密中转的 HTTP 响应不完整或格式有误。');
}

/** Keeps unread bytes in the current TLS packet between protocol reads. */
export class RelayResponseReader {
  private readonly readPacket: () => Promise<ArrayBuffer | undefined>;
  private packet: Uint8Array = new Uint8Array(0);
  private offset: number = 0;

  constructor(readPacket: () => Promise<ArrayBuffer | undefined>) {
    this.readPacket = readPacket;
  }

  private async refill(): Promise<void> {
    const next = await this.readPacket();
    if (!next?.byteLength) throw invalidResponse();
    this.packet = new Uint8Array(next);
    this.offset = 0;
  }

  private async line(limit: number): Promise<string> {
    let result = '';
    let carriageReturn = false;
    for (;;) {
      if (this.offset === this.packet.length) await this.refill();
      const value = this.packet[this.offset++];
      if (carriageReturn) {
        if (value !== 10) throw invalidResponse();
        return result;
      }
      if (value === 13) {
        carriageReturn = true;
      } else {
        if ((value < 32 && value !== 9) || value === 127 || result.length >= limit) throw invalidResponse();
        result += String.fromCharCode(value);
      }
    }
  }

  async readBytes(length: number): Promise<ArrayBuffer> {
    const output = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      if (this.offset === this.packet.length) await this.refill();
      const end = Math.min(this.packet.length, this.offset + length - written);
      output.set(this.packet.subarray(this.offset, end), written);
      written += end - this.offset;
      this.offset = end;
    }
    return output.buffer as ArrayBuffer;
  }

  async head(): Promise<RelayHttpHead> {
    const statusLine = await this.line(LINE_BYTES);
    const match = /^HTTP\/1\.[01] ([1-5]\d{2})(?: .*)?$/.exec(statusLine);
    if (!match) throw invalidResponse();
    let remaining = HEADER_BYTES - statusLine.length - 2;
    const headers: Record<string, string> = {};
    while (remaining >= 2) {
      const line = await this.line(Math.min(remaining - 2, LINE_BYTES));
      if (!line) return { status: Number(match[1]), headers: headers };
      remaining -= line.length + 2;
      const colon = line.indexOf(':');
      const key = line.slice(0, colon).toLowerCase();
      if (colon < 1 || !FIELD.test(key)) throw invalidResponse();
      // Reject prototype properties and repeated framing, encoding or file validators.
      if (headers[key] !== undefined) {
        if (typeof headers[key] !== 'string' || key === 'content-length' || key === 'transfer-encoding' ||
          key === 'content-encoding' || key === 'content-range' || key === 'etag' ||
          key.startsWith('sec-websocket-')) throw invalidResponse();
        headers[key] += ', ' + line.slice(colon + 1).trim();
      } else {
        headers[key] = line.slice(colon + 1).trim();
      }
    }
    throw invalidResponse();
  }

  private async trailers(): Promise<void> {
    let remaining = HEADER_BYTES;
    while (remaining >= 2) {
      const line = await this.line(Math.min(remaining - 2, LINE_BYTES));
      if (!line) return;
      const colon = line.indexOf(':');
      if (colon < 1 || !FIELD.test(line.slice(0, colon))) throw invalidResponse();
      remaining -= line.length + 2;
    }
    throw invalidResponse();
  }

  private async chunked(maxBytes: number, consume: (length: number) => Promise<void>): Promise<number> {
    let total = 0;
    let chunks = 0;
    for (;;) {
      const line = await this.line(CHUNK_LINE_BYTES);
      const rawSize = line.split(';', 1)[0].trim();
      if (!/^[a-f0-9]+$/i.test(rawSize)) throw invalidResponse();
      const length = parseInt(rawSize, 16);
      if (!Number.isSafeInteger(length) || length > maxBytes - total) throw invalidResponse();
      if (length === 0) break;
      // A large number of tiny chunks would otherwise amplify allocation and parsing costs.
      if (++chunks > 16384) throw invalidResponse();
      await consume(length);
      total += length;
      if (await this.line(0) !== '') throw invalidResponse();
    }
    await this.trailers();
    return total;
  }

  async finalHead(): Promise<RelayHttpHead> {
    let head = await this.head();
    for (let count = 0; head.status >= 100 && head.status < 200 && head.status !== 101 && count < 4; count++) {
      head = await this.head();
    }
    if (head.status < 200) throw invalidResponse();
    return head;
  }

  private contentLength(head: RelayHttpHead, maxBytes: number): number | undefined {
    const transfer = head.headers['transfer-encoding'];
    const lengthHeader = head.headers['content-length'];
    const encoding = head.headers['content-encoding'];
    if (encoding && encoding.toLowerCase() !== 'identity') throw invalidResponse();
    if (transfer !== undefined) {
      if (transfer.toLowerCase() !== 'chunked' || lengthHeader !== undefined) throw invalidResponse();
      return undefined;
    }
    // A reset and a graceful close are indistinguishable at the socket boundary.
    const length = Number(lengthHeader);
    if (!/^\d+$/.test(lengthHeader ?? '') || !Number.isSafeInteger(length) || length > maxBytes) throw invalidResponse();
    return length;
  }

  async streamBody(head: RelayHttpHead, maxBytes: number, write: (bytes: ArrayBuffer) => void): Promise<void> {
    const length = this.contentLength(head, maxBytes);
    const consume = async (size: number): Promise<void> => {
      for (let remaining = size; remaining > 0;) {
        const count = Math.min(remaining, STREAM_BYTES);
        write(await this.readBytes(count));
        remaining -= count;
      }
    };
    if (length === undefined) await this.chunked(maxBytes, consume);
    else await consume(length);
  }

  async response(headOnly: boolean, maxBytes: number): Promise<RelayHttpResponse> {
    const head = await this.finalHead();
    if (headOnly || head.status === 204 || head.status >= 300) {
      return { status: head.status, headers: head.headers, body: new ArrayBuffer(0) };
    }
    const length = this.contentLength(head, maxBytes);
    if (length !== undefined) return { status: head.status, headers: head.headers, body: await this.readBytes(length) };
    const segments: ArrayBuffer[] = [];
    const total = await this.chunked(maxBytes, async size => { segments.push(await this.readBytes(size)); });
    const output = new Uint8Array(total);
    let offset = 0;
    for (const segment of segments) {
      output.set(new Uint8Array(segment), offset);
      offset += segment.byteLength;
    }
    return { status: head.status, headers: head.headers, body: output.buffer as ArrayBuffer };
  }
}
