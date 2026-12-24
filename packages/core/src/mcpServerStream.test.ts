// The event stream a server of the 2025 revisions offers beside those of its answers (mcpServerStream.ts), on a
// server of the official SDK over real HTTP. The client's clock is Node's mocked setTimeout, so minutes pass at once.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getEventListeners, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mock, test } from 'node:test';
import type { TestContext } from 'node:test';
import { InMemoryEventStore } from '@modelcontextprotocol/sdk/examples/shared/inMemoryEventStore.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer as ModernMcpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { McpToolSource } from './mcpToolSource.ts';

const SECOND = 1_000;

// How long a chat the visitor left keeps its stream.
const IDLE = 15 * SECOND;

// A call that never ends would wait for the client's 60 seconds, past this limit.
const LIMIT = { timeout: 10_000 };

// A running call of the tool `restock`. Its progress names no request, so the server writes it on its own event
// stream, as the official Python library did before 1.29. `cut` ends the stream of the call's answer.
interface Restock {
  progress: (step: number) => Promise<void>;
  cut: () => void;
  finish: (text: string) => void;
}

// The calls of `restock`, and how many event streams of its own the shop holds open.
interface Shop {
  restocks: Restock[];
  streams: number;
}

// Whether the shop offers an event stream of its own, and whether it answers calls on event streams it keeps, for a
// client that comes back for a cut one. The SDK's server waits on setTimeout to write such an answer, so a test that
// mocks the clock has its shop answer in JSON.
interface ShopOptions {
  offersStream: boolean;
  keepsAnswers: boolean;
}

function shopServer({ restocks }: Shop): McpServer {
  const server = new McpServer({ name: 'shop', version: '1.0.0' });
  server.registerTool('search', { description: 'Search the catalog' },
    async () => ({ content: [{ type: 'text', text: 'Piranesi' }] }));
  // As in the sampling example of the official libraries: the tool asks the client's model, on the server's own stream.
  server.registerTool('describe', { description: 'Describe the shop' }, async () => {
    const text = await server.server.createMessage({
      messages: [{ role: 'user', content: { type: 'text', text: 'Describe the shop' } }], maxTokens: 50,
    }).then(() => 'described', (error: Error) => error.message);
    return { content: [{ type: 'text', text }] };
  });
  server.registerTool('restock', { description: 'Restock the shop' }, async ({ _meta, closeSSEStream }) => {
    const finished = Promise.withResolvers<string>();
    const progress = (step: number) => server.server.notification({
      method: 'notifications/progress', params: { progressToken: _meta!.progressToken!, progress: step },
    });
    restocks.push({ progress, cut: () => closeSSEStream!(), finish: finished.resolve });
    return { content: [{ type: 'text', text: await finished.promise }] };
  });
  return server;
}

async function listening(context: TestContext, shop: Shop,
  { offersStream, keepsAnswers }: ShopOptions): Promise<string> {
  const transports = new Map<string, StreamableHTTPServerTransport>();
  const http = createServer(async (request, response) => {
    const known = transports.get(String(request.headers['mcp-session-id']));
    const asksForStream = request.method === 'GET' && !request.headers['last-event-id'];
    if (asksForStream && !offersStream) {
      response.writeHead(405).end();
      return;
    }
    // Each request after the handshake names the protocol version too, as the revisions since 2025-06-18 ask.
    if (known && request.headers['mcp-protocol-version']) {
      if (asksForStream) {
        shop.streams += 1;
        response.on('close', () => {
          shop.streams -= 1;
        });
      }
      await known.handleRequest(request, response);
      return;
    }
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (sessionId) => {
        transports.set(sessionId, transport);
      },
      enableJsonResponse: !keepsAnswers,
      eventStore: keepsAnswers ? new InMemoryEventStore() : undefined,
      retryInterval: 1,
    });
    await shopServer(shop).connect(transport);
    await transport.handleRequest(request, response);
  });
  http.listen(0, '127.0.0.1');
  context.after(() => {
    http.closeAllConnections();
    http.close();
  });
  await once(http, 'listening');
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}

// The page of a shop, which the visitor looks at until `look` hides it. `chat` gives the source of a chat on the page
// once it read the tools, and what it sent: the signal of each GET for the server's event stream, the tool calls, and
// how many cut answers it came back for. `until` lets the requests in flight on real HTTP go on until something holds.
// `leave` hides the page until its stream closed and the server knows, since the server refuses a second one before.
// `hold` keeps the next GET from the server until the function it returns is called, or answers it with what that gets.
async function openShop(context: TestContext, { offersStream = true, keepsAnswers = false } = {}) {
  const shop: Shop = { restocks: [], streams: 0 };
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  Object.assign(globalThis, { document: page });
  context.after(() => Reflect.deleteProperty(globalThis, 'document'));
  if (!keepsAnswers) {
    mock.timers.enable({ apis: ['setTimeout'] });
    // The stream closes as its time runs out, and no timer is left for the clock of the next test.
    context.after(() => {
      mock.timers.runAll();
      mock.timers.reset();
    });
  }
  let held: Promise<Response | undefined> | undefined;
  const hold = () => {
    const { promise, resolve } = Promise.withResolvers<Response | undefined>();
    held = promise;
    return resolve;
  };
  const url = await listening(context, shop, { offersStream, keepsAnswers });
  const chat = async (server = url) => {
    const sent = { streams: [] as AbortSignal[], calls: 0, resumed: 0 };
    const source = new McpToolSource(server, 'shop', {
      fetch: async (input, init) => {
        const resumes = new Headers(init!.headers).has('last-event-id');
        let answer: Response | undefined;
        if (init!.method === 'GET' && !resumes) {
          sent.streams.push(init!.signal!);
          const waits = held;
          held = undefined;
          answer = await waits;
        }
        sent.calls += Number(String(init!.body).includes('"tools/call"'));
        const response = answer ?? await fetch(input, init);
        sent.resumed += Number(resumes);
        return response;
      },
    });
    await source.listTools();
    return { source, sent, aborted: () => sent.streams.map((signal) => signal.aborted) };
  };
  const until = async (reached: () => boolean) => {
    while (!reached()) {
      context.signal.throwIfAborted();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const look = (visibilityState: 'visible' | 'hidden') => {
    page.visibilityState = visibilityState;
    page.dispatchEvent(new Event('visibilitychange'));
  };
  const leave = () => {
    look('hidden');
    mock.timers.tick(IDLE);
    return until(() => shop.streams === 0);
  };
  return { url, restocks: shop.restocks, chat, until, look, leave, hold };
}

test('a chat in a tab the visitor left holds no event stream of the server', LIMIT, async (context) => {
  const { chat, look } = await openShop(context);
  const { source, aborted } = await chat();
  look('hidden');
  mock.timers.tick(IDLE - 1);
  await source.callTool('search', {});
  mock.timers.tick(IDLE - 1);
  assert.deepEqual(aborted(), [false], 'the requests of one question share a stream');
  mock.timers.tick(1);
  assert.deepEqual(aborted(), [true]);
  assert.equal(getEventListeners(document, 'visibilitychange').length, 0);
  await source.listTools();
  assert.deepEqual(aborted(), [true, false], 'the next request opens one again');
});

test('of the chats on a page, only the one asked last keeps its event stream', LIMIT, async (context) => {
  const { chat } = await openShop(context);
  const first = await chat();
  const second = await chat();
  mock.timers.tick(IDLE);
  assert.deepEqual([first.aborted(), second.aborted()], [[true], [false]]);
  await first.source.listTools();
  mock.timers.tick(IDLE);
  assert.deepEqual([first.aborted(), second.aborted()], [[true, false], [true]]);
});

test('a chat that asks two servers keeps the event stream of each', LIMIT, async (context) => {
  const { chat } = await openShop(context);
  const docs = await listening(context, { restocks: [], streams: 0 }, { offersStream: true, keepsAnswers: false });
  const [first, second] = [await chat(), await chat(docs)];
  mock.timers.tick(60 * SECOND);
  assert.deepEqual([first.aborted(), second.aborted()], [[false], [false]]);
});

test('a chat keeps one event stream while the visitor looks at the page', LIMIT, async (context) => {
  const { chat, look } = await openShop(context);
  const { source, aborted } = await chat();
  look('hidden');
  mock.timers.tick(IDLE - 1);
  look('visible');
  mock.timers.tick(60 * SECOND);
  await source.callTool('search', {});
  mock.timers.tick(60 * SECOND);
  assert.deepEqual(aborted(), [false]);
});

test('a chat on HTTP/2, whose requests share one connection, keeps its event stream', LIMIT, async (context) => {
  const { url, chat, look } = await openShop(context);
  const { aborted } = await chat();
  context.after(() => Reflect.deleteProperty(globalThis, 'location'));
  const OTHER_SITE = 'https://shop.example/';
  for (const [nextHopProtocol, page, closed] of [['h2', url, false], ['h3', url, false], ['h2', OTHER_SITE, true]]) {
    Object.assign(globalThis, { location: new URL(String(page)) });
    context.mock.method(performance, 'getEntriesByType', () => [{ nextHopProtocol }]);
    look('hidden');
    mock.timers.tick(IDLE);
    assert.deepEqual(aborted(), [closed], `the page ${page} on ${nextHopProtocol}`);
  }
});

test('a source outside a page keeps its event stream', LIMIT, async (context) => {
  const { chat } = await openShop(context);
  Reflect.deleteProperty(globalThis, 'document');
  const [first] = [await chat(), await chat()];
  mock.timers.tick(60 * SECOND);
  assert.deepEqual(first.aborted(), [false]);
});

test('a slow call hears the progress its server writes on its own event stream', LIMIT, async (context) => {
  const { restocks, chat, until, look } = await openShop(context);
  const { source, aborted } = await chat();
  await chat();
  look('hidden');
  const call = source.callTool('restock', {});
  await until(() => restocks.length === 1);
  for (let step = 1; step <= 9; step += 1) {
    mock.timers.tick(20 * SECOND);
    await restocks[0].progress(step);
    await source.callTool('search', {});
  }
  assert.deepEqual(aborted(), [false]);
  restocks[0].finish('Restocked');
  assert.equal(await call, 'Restocked');
});

test('a tool that asks the client\'s model reads at once that this client has none', LIMIT, async (context) => {
  const { chat, until, leave, hold } = await openShop(context);
  const { source, sent } = await chat();
  await leave();
  const release = hold();
  const call = source.callTool('describe', {});
  await until(() => sent.streams.length === 2);
  assert.equal(sent.calls, 0, 'the call waits for the stream');
  release();
  assert.match(String(await call), /Method not found/);
});

test('a call waits a second at most for the answer to a GET, and none for the first GET', LIMIT, async (context) => {
  const { chat, until, leave, hold } = await openShop(context);
  const answerFirst = hold();
  const { source, sent, aborted } = await chat();
  assert.equal(await source.callTool('search', {}), 'Piranesi');
  await leave();
  hold();
  const call = source.callTool('search', {});
  await until(() => sent.streams.length === 2);
  mock.timers.tick(SECOND - 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.calls, 1);
  mock.timers.tick(1);
  assert.equal(await call, 'Piranesi');
  answerFirst(new Response(null, { status: 503 }));
  await source.listTools();
  assert.deepEqual(aborted(), [true, false], 'the late answer to the first GET leaves the new stream open');
});

test('a call that waits for the event stream ends at once when the visitor stops it', LIMIT, async (context) => {
  const { chat, until, leave, hold } = await openShop(context);
  const { source, sent } = await chat();
  await leave();
  hold();
  const stopped = new AbortController();
  const call = source.callTool('search', {}, { signal: stopped.signal });
  await until(() => sent.streams.length === 2);
  stopped.abort();
  await assert.rejects(call, { name: 'AbortError' });
  assert.equal(sent.calls, 0);
});

for (const [first, answered] of [['an answer', true], ['no answer', false]] as const) {
  test(`a server that did not hear yet that the stream closed is asked again, after ${first} to the first GET`, LIMIT,
    async (context) => {
      const { chat, leave, hold } = await openShop(context);
      if (!answered) {
        hold();
      }
      const { source, sent } = await chat();
      await leave();
      hold()(new Response(null, { status: 409 }));
      assert.equal(await source.callTool('search', {}), 'Piranesi');
      assert.match(String(await source.callTool('describe', {})), /Method not found/);
      assert.equal(sent.streams.length, 3);
    });
}

test('a server that refuses the event stream is asked for it once', LIMIT, async (context) => {
  const { chat, until, leave } = await openShop(context, { offersStream: false });
  const { source, sent } = await chat();
  await until(() => getEventListeners(document, 'visibilitychange').length === 0);
  await leave();
  assert.equal(await source.callTool('search', {}), 'Piranesi');
  assert.equal(sent.streams.length, 1);
});

test('a server whose answer to the GET the page cannot read is asked for it once', LIMIT, async (context) => {
  const { chat, hold } = await openShop(context);
  const answer = hold();
  const { source, sent } = await chat();
  answer(Promise.reject(new TypeError('Failed to fetch')));
  await source.callTool('search', {});
  await source.callTool('search', {});
  assert.equal(sent.streams.length, 1);
});

test('a server of the 2026-07-28 revision, which has no such stream, gets no GET', LIMIT, async () => {
  const shop = createMcpHandler(() => {
    const server = new ModernMcpServer({ name: 'shop', version: '1.0.0' });
    server.registerTool('search', {}, async () => ({ content: [{ type: 'text', text: 'Piranesi' }] }));
    return server;
  });
  const methods = new Set<string>();
  const source = new McpToolSource('http://shop.example/mcp', 'shop', {
    fetch: (input, init) => {
      methods.add(init!.method!);
      return shop.fetch(new Request(input, init));
    },
  });
  assert.equal(await source.callTool('search', {}), 'Piranesi');
  assert.deepEqual([...methods], ['POST']);
});

test('a call whose answer was cut comes back for it', LIMIT, async (context) => {
  const { restocks, chat, until } = await openShop(context, { keepsAnswers: true });
  const { source, sent } = await chat();
  const call = source.callTool('restock', {});
  await until(() => restocks.length === 1);
  restocks[0].cut();
  await until(() => sent.resumed === 1);
  restocks[0].finish('Restocked');
  assert.equal(await call, 'Restocked');
});
