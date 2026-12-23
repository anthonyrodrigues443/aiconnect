import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DefaultJsonSchemaValidator } from '@modelcontextprotocol/client/_shims';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { ResultValidator } from './mcpResultValidator.ts';
import { OutputCheck } from './mcpTasks/outputCheck.ts';
import { listening } from './mcpTasks/taskServers.testing.ts';
import { McpToolSource } from './mcpToolSource.ts';

test('a booking whose time names no zone reads as the booking, as a Python server gives it', async (context) => {
  // The schema the official Python library lists for a `datetime`. It writes a value that has no zone without one.
  const outputSchema = { starts_at: z.string().meta({ format: 'date-time' }), seats: z.number() };
  const booking = { starts_at: '2026-12-23T19:30:00', seats: 4 };
  const http = createServer(async (request, response) => {
    const server = new McpServer({ name: 'restaurant', version: '1.0.0' });
    server.registerTool('book_table', { description: 'Books a table', outputSchema },
      async () => ({ content: [], structuredContent: booking }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(request, response);
  });
  const source = new McpToolSource(await listening(http, context));
  await source.listTools();
  assert.match(String(await source.callTool('book_table', {})), /"starts_at":"2026-12-23T19:30:00"/);
});

test('no format refuses a value, wherever the schema holds it', () => {
  const date = { type: 'string', format: 'date' };
  const schema = {
    $id: 'https://shop.example/booking.json',
    $defs: { enum: date },
    properties: {
      list: { items: date }, either: { anyOf: [date, { type: 'null' }], default: null },
      named: { $ref: '#/$defs/enum' }, enum: date, properties: date, cover: { type: 'string', format: 'uri' },
    },
  };
  const value = {
    list: ['soon'], either: 'soon', named: 'soon', enum: 'soon', properties: 'soon',
    cover: 'https://shop.example/café.jpg',
  };
  assert.equal(new ResultValidator().getValidator(schema)(value).valid, true);
});

test('a value its schema accepts with the formats passes, where the schema without them refuses it', () => {
  const schema = { oneOf: [{ type: 'string', format: 'date' }, { type: 'string', format: 'date-time' }] };
  assert.equal(new ResultValidator().getValidator(schema)('2026-12-23').valid, true);
});

test('a schema is built once as written and once without its formats, for every value it refuses', (context) => {
  const built = context.mock.method(DefaultJsonSchemaValidator.prototype, 'getValidator');
  const check = new ResultValidator().getValidator({ type: 'string', format: 'date' });
  check('2026-12-23');
  assert.equal(built.mock.callCount(), 1);
  for (const value of ['soon', 'later', 12]) {
    check(value);
  }
  assert.equal(built.mock.callCount(), 2);
});

test('a task\'s results, and a tool list read again, build it no second time', (context) => {
  const built = context.mock.method(DefaultJsonSchemaValidator.prototype, 'getValidator');
  const output = new OutputCheck(new ResultValidator());
  for (const on of ['soon', 'later', 'never']) {
    const properties = { on: { type: 'string', format: 'date' } };
    output.remember([{ name: 'book', inputSchema: { type: 'object' }, outputSchema: { type: 'object', properties } }]);
    output.check('book', { content: [], structuredContent: { on } });
  }
  assert.equal(built.mock.callCount(), 2);
});

test('every other keyword still refuses, a field of the data named format included', () => {
  const refused = [
    { schema: { type: 'string', format: 'date' }, value: 12 },
    { schema: { properties: { format: { type: 'string' } } }, value: { format: 12 } },
    { schema: { patternProperties: { format: { type: 'string' } } }, value: { format: 12 } },
    { schema: { definitions: { format: { type: 'string' } }, $ref: '#/definitions/format' }, value: 12 },
    { schema: { const: { format: 'pdf' } }, value: {} },
    { schema: { enum: [{ format: 'pdf' }] }, value: {} },
    { schema: { dependentSchemas: { format: { required: ['pages'] } } }, value: { format: 'pdf' } },
    { schema: { dependentRequired: { format: ['pages'] } }, value: { format: 'pdf' } },
    { schema: { dependencies: { format: ['pages'] } }, value: { format: 'pdf' } },
  ];
  const validator = new ResultValidator();
  for (const { schema, value } of refused) {
    assert.equal(validator.getValidator(schema)(value).valid, false, JSON.stringify(schema));
  }
  assert.equal(validator.getValidator({ type: 'number' })(12).valid, true, 'each schema has a check of its own');
});
