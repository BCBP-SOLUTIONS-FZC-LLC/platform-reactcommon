// A Server-Sent Events parser per the WHATWG rules (design doc §C1 /http, `ApiClient.stream`): lines end in
// LF, CR or CRLF; `event:`, `data:` (joined with LF), `id:`; `retry:` and unknown fields are ignored; a blank
// line dispatches; a line starting ':' is a comment and is never delivered. The caller feeds decoded text
// in any chunking, including a chunk that splits a line or a CRLF.

/** One dispatched frame of a stream. */
export interface StreamFrame {
  /** The `event:` name, 'message' when absent. */
  readonly event: string;
  /** The joined `data:` lines, verbatim. */
  readonly data: string;
  /** The last `id:` seen on the stream (it persists across frames, as in EventSource), when any. */
  readonly id: string | undefined;
}

export class SseParser {
  private buf = '';
  private event = '';
  private data: string[] = [];
  private dataChars = 0;
  private id: string | undefined;
  private started = false;

  /** Characters held for a frame that has not been dispatched yet (a partial line plus its fields). */
  get pending(): number {
    return this.buf.length + this.dataChars;
  }

  /** Parses `chunk`, pushing each completed frame to `out`. */
  feed(chunk: string, out: StreamFrame[]): void {
    if (!this.started) {
      this.started = true;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1); // a leading BOM
    }
    this.buf += chunk;
    let start = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const c = this.buf.charCodeAt(i);
      if (c !== 10 && c !== 13) continue;
      if (c === 13 && i === this.buf.length - 1) break; // a CR at the end may be the first half of a CRLF
      this.line(this.buf.slice(start, i), out);
      if (c === 13 && this.buf.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
    }
    this.buf = this.buf.slice(start);
  }

  private line(line: string, out: StreamFrame[]): void {
    if (line === '') {
      if (this.data.length > 0) out.push({ event: this.event || 'message', data: this.data.join('\n'), id: this.id });
      this.event = '';
      this.data = [];
      this.dataChars = 0;
      return;
    }
    if (line.charCodeAt(0) === 58) return; // ':' comment
    const colon = line.indexOf(':');
    const name = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.charCodeAt(0) === 32) value = value.slice(1);
    if (name === 'event') this.event = value;
    else if (name === 'data') {
      this.data.push(value);
      this.dataChars += value.length + 1;
    } else if (name === 'id' && !value.includes('\0')) this.id = value;
  }
}
