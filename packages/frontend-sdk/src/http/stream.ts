// Server-Sent Events with a minted ticket (design doc §C1 /http). A stream route such as Workflow's
// GET /api/v1/stream is outside the gateway's JWT chain, so the browser's EventSource (which cannot set an
// Authorization header) opens it with a short-lived ticket in the query. The ticket is minted by an
// ordinary authenticated call, so the token never leaves the API client and the identity headers are
// never sent. This module reconnects with a fresh ticket and the last event id.
import { isProblemError } from '../problem/index.ts';
import { isSameOriginPath } from '../internal/urls.ts';

/** What the ticket-mint call returns. */
export interface StreamTicket {
  readonly ticket: string;
  /** Lifetime in seconds; a ticket still valid is reused for a quick reconnect instead of minting again. */
  readonly expiresInSeconds: number;
}

export interface EventStreamMessage {
  /** The frame's `event:` name, e.g. 'workflow.WorkflowTaskCreated'. */
  readonly type: string;
  /** The frame's `data:`, verbatim (parse it yourself). */
  readonly data: string;
  /** The frame's `id:`, when present. */
  readonly id: string | undefined;
}

export type EventStreamState = 'connecting' | 'open' | 'closed';

export interface EventStreamOptions {
  /** Same-origin path of the stream, e.g. '/api/v1/stream'. The ticket and last event id are added as query values. */
  url: string;
  /**
   * Mints a ticket: an ordinary call through createApiClient (e.g. `POST /stream/tickets`), so the gateway
   * authenticates it. A 401 or 403 from it ends the stream; any other failure is retried with backoff
   * (a 429's Retry-After is honoured).
   */
  mintTicket: () => Promise<StreamTicket>;
  /** The event names to deliver (EventSource has no wildcard), e.g. ['workflow.WorkflowTaskCreated']. */
  events: readonly string[];
  onMessage: (m: EventStreamMessage) => void;
  /**
   * The server's `resync-required` control frame: it could not replay what the stream missed. Reload the
   * data you show; the next reconnect starts without a last event id.
   */
  onResync?: () => void;
  onStateChange?: (s: EventStreamState) => void;
  /** Called with each connect or mint failure that will be retried, or the one that ended the stream. */
  onError?: (e: unknown, willRetry: boolean) => void;
  /** Ends the stream when aborted. */
  signal?: AbortSignal;
  /** Query names (defaults 'ticket' and 'last_event_id', as Workflow's stream gateway). */
  query?: { ticket?: string; lastEventId?: string };
}

export interface EventStream {
  readonly state: EventStreamState;
  /** Closes the connection and stops reconnecting. Idempotent. */
  close(): void;
}

const RESYNC = 'resync-required';
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;
const TICKET_MARGIN_MS = 5_000;

type EventSourceCtor = new (url: string) => EventSource;

/**
 * Opens a ticketed SSE stream and keeps it open: on an error it closes the connection, waits (exponential
 * backoff with jitter, 1 s to 30 s, reset by a successful open), takes a fresh ticket (the previous one
 * while it is still valid) and reconnects with `last_event_id`. Never puts the ticket in a log or span.
 * Needs a browser `EventSource`; throws a TypeError without one, or for a URL that is not a same-origin path.
 */
export function openEventStream(o: EventStreamOptions): EventStream {
  if (!isSameOriginPath(o.url)) throw new TypeError(`url must be a same-origin path such as '/api/v1/stream', got ${JSON.stringify(o.url)}`);
  const ES = (globalThis as { EventSource?: EventSourceCtor }).EventSource;
  if (!ES) throw new TypeError('EventSource is not available in this environment');
  const ticketName = o.query?.ticket ?? 'ticket';
  const lastName = o.query?.lastEventId ?? 'last_event_id';

  let state: EventStreamState = 'connecting';
  let source: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let lastEventId: string | undefined;
  let cached: { ticket: string; until: number } | undefined;
  let generation = 0; // a stale mint or event from an earlier connection is ignored

  const setState = (s: EventStreamState) => {
    if (state === s) return;
    state = s;
    o.onStateChange?.(s);
  };

  const shutdown = () => {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    source?.close();
    source = undefined;
    setState('closed');
  };

  const delayFor = (e: unknown): number => {
    const backoff = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.min(attempt, 10));
    const jittered = backoff / 2 + Math.random() * (backoff / 2);
    const told = isProblemError(e) && e.retryAfterSeconds !== undefined ? e.retryAfterSeconds * 1000 : 0;
    return Math.max(jittered, told);
  };

  const retry = (e: unknown) => {
    if (state === 'closed') return;
    if (isProblemError(e) && (e.status === 401 || e.status === 403)) {
      o.onError?.(e, false);
      shutdown();
      return;
    }
    o.onError?.(e, true);
    source?.close();
    source = undefined;
    setState('connecting');
    const delay = delayFor(e);
    attempt++;
    timer = setTimeout(() => void connect(), delay);
  };

  const connect = async () => {
    timer = undefined;
    const mine = ++generation;
    let ticket: string;
    try {
      if (cached && cached.until > Date.now()) {
        ticket = cached.ticket;
      } else {
        const t = await o.mintTicket();
        if (mine !== generation) return;
        ticket = t.ticket;
        cached = { ticket, until: Date.now() + t.expiresInSeconds * 1000 - TICKET_MARGIN_MS };
      }
    } catch (e) {
      if (mine === generation) retry(e);
      return;
    }
    if (mine !== generation) return;
    const query = new URLSearchParams({ [ticketName]: ticket });
    if (lastEventId !== undefined) query.set(lastName, lastEventId);
    const es = new ES(`${o.url}?${query.toString()}`);
    source = es;
    es.onopen = () => {
      if (mine !== generation) return;
      attempt = 0;
      setState('open');
    };
    es.onerror = () => {
      if (mine !== generation) return;
      cached = undefined; // after an error the ticket may be spent or expired: mint a fresh one
      retry(new Error('the event stream disconnected'));
    };
    for (const name of new Set([...o.events, RESYNC])) {
      es.addEventListener(name, (ev) => {
        if (mine !== generation) return;
        const m = ev as MessageEvent<string>;
        if (name === RESYNC) {
          lastEventId = undefined;
          o.onResync?.();
          return;
        }
        if (m.lastEventId) lastEventId = m.lastEventId;
        o.onMessage({ type: name, data: m.data, id: m.lastEventId || undefined });
      });
    }
  };

  if (o.signal?.aborted) {
    state = 'closed';
  } else {
    o.signal?.addEventListener('abort', shutdown, { once: true });
    void connect();
  }
  return {
    get state() {
      return state;
    },
    close: shutdown,
  };
}
