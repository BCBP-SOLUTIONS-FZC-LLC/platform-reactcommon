// ApiClient.stream (design doc §C1 /http): the SSE parser, the pipeline before the first byte, and the
// rules after it (no retry, no total deadline, idle timeout, size bounds, abort and close).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RuntimeConfigSchema, setRuntimeConfig } from '../../../packages/frontend-sdk/src/config/index.ts';
import { initializeCore } from '../../../packages/frontend-sdk/src/core/index.ts';
import { createApiClient, setTokenSource, type StreamFrame, type TokenSource } from '../../../packages/frontend-sdk/src/http/index.ts';
import { SseParser, jsonFrames } from '../../../packages/frontend-sdk/src/http/sse.ts';
import { getRuntime, resetRuntimeForTests } from '../../../packages/frontend-sdk/src/internal/runtime.ts';
import { NetworkError, ProblemError, TimeoutError, parseProblemBody } from '../../../packages/frontend-sdk/src/problem/index.ts';
import { mockSse } from '../../../packages/frontend-sdk/src/testing/index.ts';

const PAGE = 'https://app.bcbpsolutions.com/t/acme/';
type Init = RequestInit & { headers: Headers };
let calls: { url: URL; init: Init }[];
let handler: (init: Init) => Response | Promise<Response>;

beforeEach(() => {
  resetRuntimeForTests();
  calls = [];
  vi.stubGlobal('location', new URL(PAGE));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: new URL(String(input)), init: init as Init });
      return handler(init as Init);
    }),
  );
  vi.spyOn(Math, 'random').mockReturnValue(0);
  initializeCore({ serviceName: 'web-app', domain: 'tender_management', environment: 'prod' });
  setRuntimeConfig(
    RuntimeConfigSchema.parse({
      api: { baseUrl: '/api', propagationAllowlist: [] },
      telemetry: {},
      auth: { idleTimeoutMs: 1_800_000, redirectPath: '/auth/callback' },
      remotes: { loadTimeoutMs: 10_000, retries: 2 },
      i18n: { defaultLocale: 'en', supportedLocales: ['en'] },
      appUpdate: { pollIntervalMs: 300_000 },
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function collect(it: AsyncIterable<StreamFrame>): Promise<StreamFrame[]> {
  const out: StreamFrame[] = [];
  for await (const f of it) out.push(f);
  return out;
}

/** A body the test pushes chunks into by hand. */
function manual() {
  const enc = new TextEncoder();
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
  return {
    response: () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    push: (s: string) => ctl.enqueue(enc.encode(s)),
    end: () => ctl.close(),
    fail: (e: unknown) => ctl.error(e),
  };
}

describe('SseParser', () => {
  const parse = (...chunks: string[]) => {
    const p = new SseParser();
    const out: StreamFrame[] = [];
    for (const c of chunks) p.feed(c, out);
    return out;
  };

  it('dispatches named and default events, joins data lines, ignores comments and retry', () => {
    expect(parse('event: draft\ndata: a\ndata: b\n\n: heartbeat\n\nretry: 5\ndata: x\n\n')).toEqual([
      { event: 'draft', data: 'a\nb', id: undefined },
      { event: 'message', data: 'x', id: undefined },
    ]);
  });

  it('is the same however the text is split, CRLF and CR included', () => {
    const text = 'event: e\r\ndata: one\r\n\r\ndata: two\r\rdata:three\n\n';
    const whole = parse(text);
    expect(whole.map((f) => f.data)).toEqual(['one', 'two', 'three']);
    for (let i = 1; i < text.length; i++) expect(parse(text.slice(0, i), text.slice(i))).toEqual(whole);
    expect(parse(...text.split(''))).toEqual(whole);
  });

  it('keeps the last id, drops a BOM, and does not deliver a frame with no data or no blank line', () => {
    expect(parse('\uFEFFid: 7\nevent: x\n\n', 'data: a\n\ndata: unfinished')).toEqual([{ event: 'message', data: 'a', id: '7' }]);
  });
});

describe('stream(): before the first byte', () => {
  it('sends the post() pipeline with an event-stream accept, the token, a fresh idempotency key and no identity headers', async () => {
    handler = () => mockSse([{ event: 'verdict', data: '{}' }]);
    setTokenSource({ getAccessToken: async () => 'tok', refresh: async () => false, onUnauthorized: () => {} });
    const s = await createApiClient().stream('POST', '/v1/answers', { body: { question: 'q' } });
    expect(s.status).toBe(200);
    expect(s.requestId).toMatch(/^[0-9a-f-]{36}$/);
    const h = calls[0]!.init.headers;
    expect(h.get('accept')).toBe('text/event-stream, application/problem+json');
    expect(h.get('authorization')).toBe('Bearer tok');
    expect(h.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.get('content-type')).toBe('application/json');
    expect(h.get('x-request-id')).toBe(s.requestId);
    expect(h.has('x-user-id')).toBe(false);
    expect(await collect(s)).toEqual([{ event: 'verdict', data: '{}', id: undefined }]);
  });

  it('rejects a refusal as a ProblemError, as post() does', async () => {
    handler = () =>
      new Response(JSON.stringify({ type: 'https://errors.company.com/platform/not-found', title: 'x', status: 404 }), {
        status: 404,
        headers: { 'content-type': 'application/problem+json' },
      });
    await expect(createApiClient().stream('POST', '/v1/answers')).rejects.toMatchObject({ status: 404 });
  });

  it('rejects a 2xx that is not an event stream with a synthetic 502', async () => {
    handler = () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
    const e = await createApiClient().stream('POST', '/v1/answers').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProblemError);
    expect((e as ProblemError).status).toBe(502);
  });

  it('refreshes once on a 401 and sends the new token', async () => {
    let n = 0;
    handler = () => (n++ === 0 ? new Response(null, { status: 401 }) : mockSse([]));
    const src: TokenSource & { token: string } = {
      token: 'old',
      getAccessToken: async () => src.token,
      refresh: async () => ((src.token = 'new'), true),
      onUnauthorized: () => {},
    };
    setTokenSource(src);
    await createApiClient().stream('POST', '/v1/answers');
    expect(calls.map((c) => c.init.headers.get('authorization'))).toEqual(['Bearer old', 'Bearer new']);
  });

  it('does not retry a POST by default, and retries it with unsafe: true on 503, with the same key', async () => {
    const busy = () => new Response(null, { status: 503 });
    handler = busy;
    await expect(createApiClient().stream('POST', '/v1/answers')).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
    calls = [];
    let n = 0;
    handler = () => (n++ === 0 ? busy() : mockSse([]));
    await createApiClient().stream('POST', '/v1/answers', { retry: { unsafe: true, attempts: 1 } });
    expect(calls).toHaveLength(2);
    expect(calls[1]!.init.headers.get('idempotency-key')).toBe(calls[0]!.init.headers.get('idempotency-key'));
  });

  it('times out waiting for headers with firstByteTimeoutMs', async () => {
    handler = (init) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    await expect(createApiClient().stream('POST', '/v1/answers', { firstByteTimeoutMs: 20 })).rejects.toBeInstanceOf(TimeoutError);
  });

  it('does not hang on a refusal whose body never ends: the first-byte deadline cuts it, leaving the synthetic problem', async () => {
    // like a real fetch body, it errors when the request's signal aborts
    handler = (init) =>
      new Response(new ReadableStream({ start: (c) => init.signal!.addEventListener('abort', () => c.error(init.signal!.reason)) }), {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
      });
    await expect(createApiClient().stream('POST', '/v1/answers', { firstByteTimeoutMs: 30 })).rejects.toMatchObject({ status: 503 });
  });

  it('finishes a stream that is aborted before it is iterated', async () => {
    const httpStream = vi.fn();
    getRuntime().instruments = { ...getRuntime().instruments, httpStream };
    const m = manual();
    handler = () => m.response();
    const ac = new AbortController();
    await createApiClient().stream('POST', '/v1/answers', { signal: ac.signal });
    ac.abort();
    expect(httpStream).toHaveBeenCalledWith(expect.any(Number), expect.objectContaining({ outcome: 'aborted' }));
  });

  it('rejects when the caller signal is already aborted', async () => {
    handler = () => mockSse([]);
    await expect(createApiClient().stream('POST', '/v1/answers', { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortedError' });
  });
});

describe('stream(): after the first byte', () => {
  it('has no total deadline: it outlives firstByteTimeoutMs', async () => {
    handler = () => mockSse([{ data: 'a' }, { data: 'b', delayMs: 60 }]);
    const s = await createApiClient().stream('POST', '/v1/answers', { firstByteTimeoutMs: 30 });
    expect((await collect(s)).map((f) => f.data)).toEqual(['a', 'b']);
  });

  it('delivers frames as they arrive, before the response ends', async () => {
    const m = manual();
    handler = () => m.response();
    const s = await createApiClient().stream('POST', '/v1/answers');
    const it = s[Symbol.asyncIterator]();
    m.push('event: draft\ndata: {"delta":"Hi"}\n\n');
    expect((await it.next()).value).toMatchObject({ event: 'draft', data: '{"delta":"Hi"}' });
    m.push('event: verdict\ndata: {}\n\n');
    m.end();
    expect((await it.next()).value).toMatchObject({ event: 'verdict' });
    expect((await it.next()).done).toBe(true);
  });

  it('is single use', async () => {
    handler = () => mockSse([]);
    const s = await createApiClient().stream('POST', '/v1/answers');
    await collect(s);
    expect(() => s[Symbol.asyncIterator]()).toThrow(TypeError);
  });

  it('never retries after the first byte: a drop throws NetworkError and fetch ran once', async () => {
    handler = () => mockSse([{ data: 'a' }, { data: 'b' }], { dropAfter: 1 });
    const s = await createApiClient().stream('POST', '/v1/answers', { retry: { unsafe: true } });
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const f of s) seen.push(f.data);
      })(),
    ).rejects.toBeInstanceOf(NetworkError);
    expect(seen).toEqual(['a']);
    expect(calls).toHaveLength(1);
  });

  it('ends with TimeoutError after idleTimeoutMs of silence, and a comment resets the timer', async () => {
    const m = manual();
    handler = () => m.response();
    const s = await createApiClient().stream('POST', '/v1/answers', { idleTimeoutMs: 80 });
    const it = s[Symbol.asyncIterator]();
    const next = it.next();
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 40));
      m.push(': heartbeat\n\n'); // 160 ms in all, longer than the idle limit
    }
    m.push('data: late\n\n');
    expect((await next).value).toMatchObject({ data: 'late' });
    await expect(it.next()).rejects.toBeInstanceOf(TimeoutError);
  });

  it('ends without throwing after close(), and aborts the request', async () => {
    const m = manual();
    handler = () => m.response();
    const s = await createApiClient().stream('POST', '/v1/answers');
    const it = s[Symbol.asyncIterator]();
    const pending = it.next();
    s.close();
    s.close(); // idempotent
    expect((await pending).done).toBe(true);
    expect(calls[0]!.init.signal!.aborted).toBe(true);
  });

  it('ends without throwing after the caller aborts', async () => {
    const m = manual();
    handler = () => m.response();
    const ac = new AbortController();
    const s = await createApiClient().stream('POST', '/v1/answers', { signal: ac.signal });
    const pending = s[Symbol.asyncIterator]().next();
    ac.abort();
    expect((await pending).done).toBe(true);
  });

  it('aborts the request when the consumer breaks out of the loop', async () => {
    handler = () => mockSse([{ data: 'a' }, { data: 'b' }]);
    const s = await createApiClient().stream('POST', '/v1/answers');
    for await (const f of s) {
      expect(f.data).toBe('a');
      break;
    }
    expect(calls[0]!.init.signal!.aborted).toBe(true);
  });

  it('ends a frame over 1 MiB with a 502 problem', async () => {
    const m = manual();
    handler = () => m.response();
    const s = await createApiClient().stream('POST', '/v1/answers');
    const it = s[Symbol.asyncIterator]();
    const next = it.next();
    m.push(`data: ${'x'.repeat((1 << 20) + 1)}`);
    await expect(next).rejects.toMatchObject({ status: 502 });
  });

  it('also bounds a frame that arrives whole in one chunk', async () => {
    const m = manual();
    handler = () => m.response();
    const s = await createApiClient().stream('POST', '/v1/answers');
    const next = s[Symbol.asyncIterator]().next();
    m.push(`data: ${'x'.repeat((1 << 20) + 1)}\n\n`);
    await expect(next).rejects.toMatchObject({ status: 502 });
  });

  it('ends a stream nobody iterates or closes after the idle timeout, and the iterator then reports it', async () => {
    const httpStream = vi.fn();
    getRuntime().instruments = { ...getRuntime().instruments, httpStream };
    const m = manual();
    handler = (init) => (init.signal!.addEventListener('abort', () => m.fail(init.signal!.reason)), m.response());
    const s = await createApiClient().stream('POST', '/v1/answers', { idleTimeoutMs: 30 });
    await vi.waitFor(() => expect(httpStream).toHaveBeenCalledWith(expect.any(Number), expect.objectContaining({ outcome: 'idle_timeout' })));
    await expect(collect(s)).rejects.toBeInstanceOf(TimeoutError);
  });

  it('a 2xx with no body is an empty, complete stream', async () => {
    const httpStream = vi.fn();
    getRuntime().instruments = { ...getRuntime().instruments, httpStream };
    handler = () => new Response(null, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    expect(await collect(await createApiClient().stream('POST', '/v1/answers'))).toEqual([]);
    expect(httpStream).toHaveBeenCalledWith(expect.any(Number), expect.objectContaining({ outcome: 'complete' }));
  });

  it('records the status at the first byte and the outcome at the end; no body, token or data in the span or the metrics', async () => {
    const httpClient = vi.fn();
    const httpStream = vi.fn();
    getRuntime().instruments = { ...getRuntime().instruments, httpClient, httpStream };
    handler = () => mockSse([{ data: 'secret-frame' }]);
    const s = await createApiClient({ mfe: 'drafting' }).stream('POST', '/v1/answers', { body: { question: 'secret-body' } });
    expect(httpClient).toHaveBeenCalledWith(expect.any(Number), expect.objectContaining({ route: '/v1/answers', status_class: '2xx', mfe: 'drafting' }));
    expect(httpStream).not.toHaveBeenCalled();
    await collect(s);
    expect(httpStream).toHaveBeenCalledWith(expect.any(Number), { method: 'POST', route: '/v1/answers', outcome: 'complete', mfe: 'drafting' });
    expect(JSON.stringify([httpClient.mock.calls, httpStream.mock.calls])).not.toMatch(/secret/);
  });

  it('records outcome aborted for close() and idle_timeout for silence', async () => {
    const httpStream = vi.fn();
    getRuntime().instruments = { ...getRuntime().instruments, httpStream };
    const m = [manual(), manual()];
    let n = 0;
    handler = () => m[n++]!.response();
    const a = await createApiClient().stream('POST', '/v1/answers');
    a.close();
    const b = await createApiClient().stream('POST', '/v1/answers', { idleTimeoutMs: 20 });
    await expect(collect(b)).rejects.toBeInstanceOf(TimeoutError);
    expect(httpStream.mock.calls.map((c) => (c[1] as { outcome: string }).outcome)).toEqual(['aborted', 'idle_timeout']);
  });
});

describe('stream(): more bounds and options', () => {
  it('ends a stream over 16 MiB with a 502 problem, whatever the frame sizes', async () => {
    const enc = new TextEncoder();
    const frame = enc.encode(`data: ${'y'.repeat(900_000)}\n\n`); // under the frame bound
    handler = () =>
      new Response(new ReadableStream<Uint8Array>({ pull: (c) => c.enqueue(frame) }, { highWaterMark: 0 }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    let seen = 0;
    const e = await (async () => {
      for await (const _ of await createApiClient().stream('POST', '/v1/answers')) seen++;
    })().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProblemError);
    expect((e as ProblemError).status).toBe(502);
    expect(seen).toBeGreaterThan(10);
    expect(seen).toBeLessThanOrEqual(19);
  });

  it('an anonymous client sends no token on a stream, even when asked', async () => {
    handler = () => mockSse([]);
    setTokenSource({ getAccessToken: async () => 'tok', refresh: async () => false, onUnauthorized: () => {} });
    await createApiClient({ auth: false }).stream('POST', '/v1/answers', { auth: true });
    expect(calls[0]!.init.headers.has('authorization')).toBe(false);
  });

  it('retries a GET stream before the first byte by default, not after', async () => {
    let n = 0;
    handler = () => (n++ === 0 ? new Response(null, { status: 503 }) : mockSse([{ data: 'a' }], { dropAfter: 1 }));
    const s = await createApiClient().stream('GET', '/v1/feed');
    expect(calls).toHaveLength(2);
    await expect(collect(s)).rejects.toBeInstanceOf(NetworkError);
    expect(calls).toHaveLength(2);
  });

  it('reads the wire format R&G writes: named events, a heartbeat comment, a terminal verdict', async () => {
    const text =
      'event: draft\ndata: {"delta":"The access route ","citation_refs":["c-07"]}\n\n: heartbeat\n\n' +
      'event: verdict\ndata: {"artefact_id":"a1","evidence_tier":"PARTIAL"}\n\n';
    handler = () => new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' } });
    const frames: { event: string; data: unknown }[] = [];
    for await (const f of jsonFrames<unknown>(await createApiClient().stream('POST', '/v1/sections/drafts', { body: {} }))) frames.push({ event: f.event, data: f.data });
    expect(frames.map((f) => f.event)).toEqual(['draft', 'verdict']);
    expect(frames[1]!.data).toMatchObject({ evidence_tier: 'PARTIAL' });
  });

  it('jsonFrames throws a TypeError that does not quote the frame', async () => {
    handler = () => mockSse([{ event: 'draft', data: 'secret draft text' }]);
    const e = await collect(jsonFrames(await createApiClient().stream('POST', '/v1/answers'))).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TypeError);
    expect(String((e as Error).message)).not.toMatch(/secret/);
  });
});

describe('stream(): sign-out', () => {
  it('ends an open stream with AbortedError when the user is forgotten, and a close() ends quietly', async () => {
    const m = manual();
    handler = () => m.response();
    const s = await createApiClient().stream('POST', '/v1/answers');
    const pending = s[Symbol.asyncIterator]().next();
    for (const end of [...getRuntime().openStreams]) end(); // what auth's forgetUser does
    await expect(pending).rejects.toMatchObject({ name: 'AbortedError' });
    expect(getRuntime().openStreams.size).toBe(0);
  });
});

describe('parseProblemBody and mockSse', () => {
  it('turns an error frame into a ProblemError with the body status', async () => {
    const p = await parseProblemBody('{"type":"https://errors.company.com/platform/service-unavailable","title":"x","status":503,"errorCode":"INFERENCE_UNAVAILABLE"}');
    expect(p).toBeInstanceOf(ProblemError);
    expect(p.status).toBe(503);
    expect(p.errorCode).toBe('INFERENCE_UNAVAILABLE');
  });

  it('uses 500 when init.status is outside 4xx/5xx and the body has none, and passes the request id through', async () => {
    const p = await parseProblemBody('{"type":"https://errors.company.com/platform/not-found","title":"x"}', { status: 200, requestId: 'rid-1' });
    expect(p.status).toBe(500);
    expect(p.requestId).toBe('rid-1');
  });

  it('makes a synthetic problem from text that is not a problem', async () => {
    expect((await parseProblemBody('not json')).status).toBe(500);
    expect((await parseProblemBody('{}', { status: 502 })).status).toBe(502);
  });

  it('mockSse writes comments, events and multi-line data', async () => {
    const res = mockSse([{ comment: 'heartbeat' }, { event: 'draft', data: 'a\nb' }], { headers: { 'x-trace-id': 't' } });
    expect(res.headers.get('x-trace-id')).toBe('t');
    expect(await res.text()).toBe(': heartbeat\n\nevent: draft\ndata: a\ndata: b\n\n');
  });
});
