import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openEventStream, type EventStreamMessage, type StreamTicket } from '../../../packages/frontend-sdk/src/http/index.ts';
import { ProblemError } from '../../../packages/frontend-sdk/src/problem/index.ts';

// Workflow Stream Gateway's contract: POST /stream/tickets, then GET /stream?ticket=…&last_event_id=…

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  listeners = new Map<string, (ev: unknown) => void>();
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener(name: string, fn: (ev: unknown) => void) {
    this.listeners.set(name, fn);
  }
  close() {
    this.closed = true;
  }
  emit(name: string, data: string, lastEventId = '') {
    this.listeners.get(name)?.({ data, lastEventId });
  }
}

const problem = (status: number, retryAfterSeconds?: number) =>
  new ProblemError({ type: 'about:blank', title: 't', status, extensions: {} }, retryAfterSeconds === undefined ? {} : { retryAfterSeconds });
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const last = () => FakeEventSource.all[FakeEventSource.all.length - 1]!;

describe('openEventStream (Workflow Stream Gateway ticket flow)', () => {
  let minted: number;
  const mint = vi.fn(async (): Promise<StreamTicket> => ({ ticket: `t${++minted}`, expiresInSeconds: 60 }));
  beforeEach(() => {
    vi.useFakeTimers();
    minted = 0;
    mint.mockClear();
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const open = (extra: Partial<Parameters<typeof openEventStream>[0]> = {}) => {
    const messages: EventStreamMessage[] = [];
    const stream = openEventStream({ url: '/api/v1/stream', mintTicket: mint, events: ['workflow.WorkflowTaskCreated'], onMessage: (m) => messages.push(m), ...extra });
    return { stream, messages };
  };

  it('mints a ticket, opens the URL with it, and delivers named events with their ids', async () => {
    const { stream, messages } = open();
    await flush();
    expect(last().url).toBe('/api/v1/stream?ticket=t1');
    expect(stream.state).toBe('connecting');
    last().onopen!();
    expect(stream.state).toBe('open');
    last().emit('workflow.WorkflowTaskCreated', '{"a":1}', '42');
    expect(messages).toEqual([{ type: 'workflow.WorkflowTaskCreated', data: '{"a":1}', id: '42' }]);
  });

  it('on a disconnect, backs off, reconnects with a fresh ticket and last_event_id', async () => {
    const { stream } = open();
    await flush();
    last().onopen!();
    last().emit('workflow.WorkflowTaskCreated', 'x', '7');
    const first = last();
    first.onerror!();
    expect(first.closed).toBe(true);
    expect(stream.state).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(last().url).toBe('/api/v1/stream?ticket=t2&last_event_id=7'); // the failed one's ticket is not reused
    last().onopen!();
    expect(stream.state).toBe('open');
  });

  it('backoff grows and is reset by a successful open', async () => {
    open();
    await flush();
    last().onerror!();
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(FakeEventSource.all).toHaveLength(2);
    last().onerror!(); // second failure waits 2 s ± jitter (1 to 2 s)
    await vi.advanceTimersByTimeAsync(900);
    expect(FakeEventSource.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_200);
    await flush();
    expect(FakeEventSource.all).toHaveLength(3);
    last().onopen!();
    last().onerror!();
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(FakeEventSource.all).toHaveLength(4);
  });

  it('resync-required reaches onResync and the next reconnect has no last_event_id', async () => {
    const onResync = vi.fn();
    open({ onResync });
    await flush();
    last().onopen!();
    last().emit('workflow.WorkflowTaskCreated', 'x', '9');
    last().emit('resync-required', '');
    expect(onResync).toHaveBeenCalledOnce();
    last().onerror!();
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(last().url).toBe('/api/v1/stream?ticket=t2');
  });

  it('a failed mint is retried; a 429 waits for its Retry-After', async () => {
    mint.mockRejectedValueOnce(problem(429, 20));
    const onError = vi.fn();
    open({ onError });
    await flush();
    expect(onError).toHaveBeenCalledWith(expect.any(ProblemError), true);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(mint).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_500);
    await flush();
    expect(mint).toHaveBeenCalledTimes(2);
    expect(last().url).toBe('/api/v1/stream?ticket=t1');
  });

  it('a 401 or 403 from the mint ends the stream without retrying', async () => {
    mint.mockRejectedValueOnce(problem(401));
    const onError = vi.fn();
    const { stream } = open({ onError });
    await flush();
    expect(onError).toHaveBeenCalledWith(expect.any(ProblemError), false);
    expect(stream.state).toBe('closed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mint).toHaveBeenCalledTimes(1);
    expect(FakeEventSource.all).toHaveLength(0);
  });

  it('close() and an aborted signal stop everything, including a pending reconnect', async () => {
    const ac = new AbortController();
    const { stream } = open({ signal: ac.signal });
    await flush();
    last().onerror!();
    ac.abort();
    expect(stream.state).toBe('closed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeEventSource.all).toHaveLength(1);
    stream.close(); // idempotent

    const pre = new AbortController();
    pre.abort();
    const { stream: s2 } = open({ signal: pre.signal });
    await flush();
    expect(s2.state).toBe('closed');
    expect(FakeEventSource.all).toHaveLength(1);
  });

  it('ignores events from a connection that was replaced', async () => {
    const { messages } = open();
    await flush();
    const old = last();
    old.onerror!();
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    old.emit('workflow.WorkflowTaskCreated', 'stale', '1');
    expect(messages).toEqual([]);
  });

  it('never puts the ticket in what it reports: onError, state changes or a thrown error', async () => {
    const seen: unknown[] = [];
    mint.mockResolvedValueOnce({ ticket: 'SECRET-TICKET', expiresInSeconds: 60 });
    open({ onError: (e) => seen.push(e), onStateChange: (s) => seen.push(s) });
    await flush();
    expect(last().url).toContain('SECRET-TICKET');
    last().onerror!();
    mint.mockRejectedValueOnce(problem(503));
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(JSON.stringify(seen, (_k, v) => (v instanceof Error ? { name: v.name, message: v.message } : v))).not.toContain('SECRET-TICKET');
  });

  it('refuses a URL that is not a same-origin path, and a page without EventSource', () => {
    expect(() => open({ url: 'https://evil.example/stream' })).toThrow(TypeError);
    expect(() => open({ url: '/stream?x=1' })).toThrow(TypeError);
    expect(() => open({ url: '/api/../admin/stream' })).toThrow(TypeError);
    expect(() => open({ url: '/api/./stream' })).toThrow(TypeError);
    vi.stubGlobal('EventSource', undefined);
    expect(() => open()).toThrow(/EventSource is not available/);
  });
});
