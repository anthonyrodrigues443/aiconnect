// The event stream a server of the 2025 revisions offers beside those of its answers. The MCP client asks for it with
// a GET right after the handshake and holds it for as long as the page lives. A browser on HTTP/1.1 keeps 6
// connections to one site for all its tabs, so 6 chats the visitor had asked something, in other tabs or in views
// they left, kept the site from loading a page, and its own requests waited too. A running call needs the stream:
// some servers write its progress there, as the official Python library did before 1.29, and a tool that asks the
// client something there waits for the answer. So the client's own GET gets the 405 of a server without the stream,
// and the source holds the stream itself. The chat asked last keeps it while the visitor looks at the page, as the
// client would, and over HTTP/2, where they all share one connection, every chat does. Any other closes it after 15
// seconds without a request and opens it again with the next. A call then waits until the server answered that GET,
// since a question its tool asks the client before that is lost.

import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { McpFetch } from './mcpToolSource.ts';

// Longer than a model mostly takes between two calls of one answer.
const IDLE_MS = 15_000;

// The longest a call waits for a stream that opens again. Some servers answer the GET only with its first event, as
// the official Node adapter does.
const OPENING_MS = 1_000;

// There is no page in Node.js, where a source keeps its stream: nothing limits its connections to one server.
const currentPage = () => (typeof document === 'undefined' ? undefined : document);

// Whether the browser sends the page's requests to the server over one connection: the server is on the page's own
// origin, and the page came over HTTP/2 or HTTP/3. The `performance` of jsdom lists no entries.
function sharesConnection({ origin }: URL): boolean {
  return origin === globalThis.location?.origin && (performance.getEntriesByType?.('navigation') ?? [])
    .some((page) => /^h[23]$/.test((page as PerformanceNavigationTiming).nextHopProtocol));
}

export class ServerStream {
  // For each server, the stream of the chat asked last on this page.
  private static readonly latest = new Map<string, ServerStream>();
  readonly transport: StreamableHTTPClientTransport;
  private readonly url: URL;
  private readonly send: McpFetch;
  // Set once the client asked for the stream, until the first GET for it fails.
  private offered = false;
  private running = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stream: StreamableHTTPClientTransport | undefined;
  // Set once a GET for the stream went out.
  private opened: Promise<void> | undefined;

  constructor(url: URL, send: McpFetch) {
    this.url = url;
    this.send = send;
    this.transport = new StreamableHTTPClientTransport(url, { fetch: (input, init) => this.clientFetch(input, init) });
  }

  // Runs `work` with the stream open. `opened` settles once a stream that was closed is open again.
  async during<T>(work: (opened: Promise<void>) => Promise<T>): Promise<T> {
    clearTimeout(this.timer);
    this.running += 1;
    // A process in Node.js can ask one address for each visitor, and would keep a source for every one of them.
    if (currentPage()) {
      const before = ServerStream.latest.get(this.url.href);
      ServerStream.latest.set(this.url.href, this);
      before?.closeOnceLeft();
    }
    this.open();
    try {
      return await work(this.opened ?? Promise.resolve());
    } finally {
      this.running -= 1;
      this.closeOnceLeft();
    }
  }

  close(): void {
    currentPage()?.removeEventListener('visibilitychange', this.closeOnceLeft);
    this.stream?.close().catch(() => {});
    this.stream = undefined;
  }

  // The fetch of the client's transport. Its GET for the stream is not sent, and the next request opens the source's
  // own. A GET that names the last event it read goes through: it resumes the answer of a call whose stream was cut.
  private async clientFetch(input: string | URL, init?: RequestInit): Promise<Response> {
    if (init?.method !== 'GET' || new Headers(init.headers).has('last-event-id')) {
      return this.send(input, init);
    }
    this.offered = true;
    return new Response(null, { status: 405 });
  }

  // The stream gets a transport of its own, which ends it for good when it closes. When the first GET fails, the server
  // is asked no more, and its calls are left to their 60 seconds. A later GET can fail for a moment only, as with a
  // server that has yet to learn that the last stream closed, so the next request sends another.
  private open(): void {
    if (this.stream || !this.offered) {
      return;
    }
    const first = !this.opened;
    let open = false;
    const { sessionId, protocolVersion } = this.transport;
    const stream = new StreamableHTTPClientTransport(this.url, {
      sessionId,
      protocolVersion,
      fetch: async (input, init) => {
        const response = await this.send(input, init);
        open = response.ok;
        return response;
      },
    });
    stream.onmessage = (message) => this.transport.onmessage?.(message);
    this.stream = stream;
    currentPage()?.addEventListener('visibilitychange', this.closeOnceLeft);
    // With no last event to name, the GET asks for the server's own stream.
    const answered = stream.start().then(() => stream.resumeStream('')).catch(() => {}).then(() => {
      if (!open && this.stream === stream) {
        this.offered = !first;
        this.close();
      }
    });
    // The first GET has the time of the tool list before a call needs the stream, as the client's own has.
    this.opened = first ? Promise.resolve() : Promise.race([answered, new Promise<void>((resolve) => {
      setTimeout(resolve, OPENING_MS);
    })]);
  }

  // Closes the stream in 15 seconds when no request runs and the visitor left the chat, for another one on the page or
  // for another tab.
  private readonly closeOnceLeft = (): void => {
    clearTimeout(this.timer);
    const page = currentPage();
    const left = page && (ServerStream.latest.get(this.url.href) !== this || page.visibilityState === 'hidden');
    if (this.stream && left && this.running === 0 && !sharesConnection(this.url)) {
      this.timer = setTimeout(() => this.close(), IDLE_MS);
    }
  };
}
