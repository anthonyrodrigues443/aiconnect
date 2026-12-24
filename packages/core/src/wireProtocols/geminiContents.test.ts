// Unit tests of the Gemini `generateContent` request as the wallet reads it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processorTime } from '../processorTime.testing.ts';
import { WalletRequestError } from '../walletProvider.ts';
import { geminiContents } from './geminiContents.ts';

const URL_GENERATE = new URL('https://generativelanguage.googleapis.com/v1beta/models/gemini:generateContent');
const QUESTION = [{ role: 'user', parts: [{ text: 'Find me a book' }] }];

test('a nullable enum keeps null among its values, so the null its type allows passes', () => {
  const { request } = geminiContents.read({
    contents: QUESTION,
    tools: [{ functionDeclarations: [{
      name: 'search',
      parameters: {
        type: 'OBJECT',
        properties: {
          size: { type: 'STRING', nullable: true, enum: ['S', 'M'] },
          genre: { type: 'STRING', enum: ['novel', 'poetry'] },
        },
      },
    }] }],
  }, URL_GENERATE);
  const properties = request.tools?.[0].inputSchema.properties as Record<string, unknown>;
  assert.deepEqual(properties.size, { type: ['string', 'null'], enum: ['S', 'M', null] });
  assert.deepEqual(properties.genre, { type: 'string', enum: ['novel', 'poetry'] });
});

// A null description went on to AI Wallet, which refuses a tool whose description is not a text with a 400. The chat
// completions reader reads a null description as an empty one too.
test('a function declared with a null description reads with an empty one, as one declared without', () => {
  const { request } = geminiContents.read({
    contents: QUESTION,
    tools: [{ functionDeclarations: [{ name: 'search', description: null }, { name: 'reserve' }] }],
  }, URL_GENERATE);
  assert.deepEqual(request.tools?.map((tool) => tool.description), ['', '']);
});

test('the int64 bounds Google\'s Gen AI SDK writes as strings become the integers JSON Schema takes', () => {
  const { request } = geminiContents.read({
    contents: QUESTION,
    tools: [{ functionDeclarations: [{
      name: 'search',
      parameters: {
        type: 'OBJECT',
        minProperties: '1',
        maxProperties: '2',
        properties: {
          moods: { type: 'ARRAY', items: { type: 'STRING', minLength: '3' }, minItems: '1', maxItems: '3' },
          title: { type: 'STRING', minLength: '2', maxLength: '80' },
          pages: { type: 'INTEGER', minimum: 1 },
        },
      },
    }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: { type: 'ARRAY', items: { type: 'STRING' }, maxItems: '5' },
    },
  }, URL_GENERATE);
  const schema = request.tools?.[0].inputSchema as Record<string, unknown>;
  assert.equal(schema.minProperties, 1);
  assert.equal(schema.maxProperties, 2);
  const properties = schema.properties as Record<string, unknown>;
  assert.deepEqual(properties.moods, {
    type: 'array', items: { type: 'string', minLength: 3 }, minItems: 1, maxItems: 3,
  });
  assert.deepEqual(properties.title, { type: 'string', minLength: 2, maxLength: 80 });
  assert.deepEqual(properties.pages, { type: 'integer', minimum: 1 });
  const format = request.options?.responseFormat;
  assert.deepEqual(format?.schema, { type: 'array', items: { type: 'string' }, maxItems: 5 });
});

test('the values of a number enum, which Google\'s Gen AI SDK writes as strings, become numbers', () => {
  const apartment = { type: 'INTEGER', format: 'enum', enum: ['101', '201', '301'] };
  const { request } = geminiContents.read({
    contents: QUESTION,
    tools: [{ functionDeclarations: [{
      name: 'reserve',
      parameters: {
        type: 'OBJECT',
        properties: {
          apartment,
          floor: { type: 'INTEGER', nullable: true, enum: ['1', '2'] },
          rate: { type: 'NUMBER', enum: ['0.5', '1'] },
          code: { type: 'STRING', enum: ['101', '201'] },
        },
      },
    }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: apartment },
  }, URL_GENERATE);
  const properties = request.tools?.[0].inputSchema.properties as Record<string, { enum: unknown[] }>;
  assert.deepEqual(properties.apartment.enum, [101, 201, 301]);
  assert.deepEqual(properties.floor.enum, [1, 2, null]);
  assert.deepEqual(properties.rate.enum, [0.5, 1]);
  assert.deepEqual(properties.code.enum, ['101', '201']);
  assert.deepEqual(request.options?.responseFormat?.schema?.enum, [101, 201, 301]);
});

test('allowedFunctionNames offers the model only the functions it names', () => {
  const tools = [{ functionDeclarations: [{ name: 'search' }, { name: 'reserve' }, { name: 'cancel' }] }];
  const read = (functionCallingConfig: Record<string, unknown>) => geminiContents.read(
    { contents: QUESTION, tools, toolConfig: { functionCallingConfig } },
    URL_GENERATE,
  ).request;

  const several = read({ mode: 'ANY', allowedFunctionNames: ['search', 'reserve'] });
  assert.deepEqual(several.tools?.map((tool) => tool.name), ['search', 'reserve']);
  assert.equal(several.options?.toolChoice, 'required');

  const one = read({ mode: 'ANY', allowedFunctionNames: ['cancel'] });
  assert.deepEqual(one.tools?.map((tool) => tool.name), ['cancel']);
  assert.deepEqual(one.options?.toolChoice, { name: 'cancel' });

  const all = read({ mode: 'AUTO' });
  assert.deepEqual(all.tools?.map((tool) => tool.name), ['search', 'reserve', 'cancel']);
});

test('an allowed function name the request does not declare is refused with a 400 that names it', () => {
  const tools = [{ functionDeclarations: [{ name: 'search' }] }];
  for (const mode of ['ANY', 'AUTO']) {
    const toolConfig = { functionCallingConfig: { mode, allowedFunctionNames: ['reserve'] } };
    assert.throws(() => geminiContents.read({ contents: QUESTION, tools, toolConfig }, URL_GENERATE), {
      status: 400, message: 'The allowed tools name reserve, which the request does not declare',
    });
  }
});

test('a request for logprobs is refused with a 400, since the answer would come back without them', () => {
  const generationConfig = { responseLogprobs: true, logprobs: 3 };
  assert.throws(() => geminiContents.read({ contents: QUESTION, generationConfig }, URL_GENERATE), {
    status: 400, message: 'AI Wallet does not take logprobs: its answers carry no token likelihoods',
  });
  const read = geminiContents.read({ contents: QUESTION, generationConfig: { responseLogprobs: false } }, URL_GENERATE);
  assert.deepEqual(read.request.messages, [{ role: 'user', content: 'Find me a book' }]);
});

test('an enum answer is refused with a 400, since the model would answer in free text without its schema', () => {
  const generationConfig = (responseMimeType?: string) => ({
    responseMimeType, responseSchema: { type: 'STRING', enum: ['positive', 'negative', 'neutral'] },
  });
  const read = (mimeType?: string) => geminiContents.read(
    { contents: QUESTION, generationConfig: generationConfig(mimeType) }, URL_GENERATE,
  ).request.options?.responseFormat;
  assert.throws(() => read('text/x.enum'), {
    status: 400,
    message: 'AI Wallet does not take answers of type text/x.enum; ask for application/json with a schema instead',
  });
  assert.deepEqual(read('application/json'), {
    type: 'json', schema: { type: 'string', enum: ['positive', 'negative', 'neutral'] },
  });
  assert.equal(read('text/plain'), undefined);
});

test('a cache stored by Google is refused, since the model would answer without its contents', () => {
  const cached = { contents: QUESTION, cachedContent: 'cachedContents/abc' };
  assert.throws(() => geminiContents.read(cached, URL_GENERATE), {
    status: 400, message: 'AI Wallet does not take the field cachedContent',
  });
});

test('a setting of generationConfig no list holds is refused with a 400 naming it, and an ignored one passes', () => {
  const read = (generationConfig: Record<string, unknown>) => geminiContents.read(
    { contents: QUESTION, generationConfig }, URL_GENERATE,
  ).request.options;
  assert.throws(() => read({ logprobs: 3 }), {
    status: 400, message: 'AI Wallet does not take the field generationConfig.logprobs',
  });
  assert.throws(() => read({ speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } }), {
    status: 400, message: 'AI Wallet does not take the field generationConfig.speechConfig',
  });
  const options = read({ temperature: 0.4, seed: 7, topK: 40, thinkingConfig: { thinkingBudget: 1024 } });
  assert.equal(options?.temperature, 0.4);
});

test('a function response carries the images of its parts after its response, and refuses a file there', () => {
  const contents = [
    ...QUESTION,
    { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'cover', args: {} } }] },
    { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'cover', response: { title: 'Dune' } } }] },
  ];
  const tools = [{ functionDeclarations: [{ name: 'cover' }] }];
  const answered = geminiContents.read({ contents, tools }, URL_GENERATE).request;
  assert.deepEqual(answered.messages.at(-1), {
    role: 'tool', toolCallId: 'c1', name: 'cover', content: '{"title":"Dune"}',
  });
  const responseWith = (parts: unknown[]) => ({
    role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'cover', response: {}, parts } }],
  });
  contents[2] = responseWith([{ inlineData: { mimeType: 'image/png', data: 'iVBO', displayName: 'cover.png' } }]);
  assert.deepEqual(geminiContents.read({ contents, tools }, URL_GENERATE).request.messages.at(-1), {
    role: 'tool', toolCallId: 'c1', name: 'cover',
    content: [{ type: 'text', text: '{}' }, { type: 'image', url: 'data:image/png;base64,iVBO' }],
  });
  contents[2] = responseWith([{ inlineData: { mimeType: 'application/pdf', data: 'JVBERi0' } }]);
  assert.throws(() => geminiContents.read({ contents, tools }, URL_GENERATE), {
    status: 400, message: 'AI Wallet does not take files inside tool results',
  });
});

test('a function response with an error reads as a failed tool\'s result, as Gemini reads its error key', () => {
  const resultOf = (functionResponse: Record<string, unknown>) => geminiContents.read({
    contents: [
      ...QUESTION,
      { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'cover', args: {} } }] },
      { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'cover', ...functionResponse } }] },
    ],
  }, URL_GENERATE).request.messages.at(-1)?.content;
  assert.equal(resultOf({ response: { name: 'cover', error: 'No such cover' } }),
    'Tool error: {"name":"cover","error":"No such cover"}');
  // Google's Gen AI SDK sends an MCP tool's failed result as the error.
  const failure = { error: { content: [{ type: 'text', text: 'No such cover' }], isError: true } };
  assert.equal(resultOf({ response: failure }), `Tool error: ${JSON.stringify(failure)}`);
  for (const error of [null, '', false]) {
    assert.equal(resultOf({ response: { title: 'Dune', error } }), JSON.stringify({ title: 'Dune', error }));
  }
  const image = { inlineData: { mimeType: 'image/png', data: 'iVBO' } };
  assert.deepEqual(resultOf({ response: { error: 'Blurred' }, parts: [image] }), [
    { type: 'text', text: 'Tool error: {"error":"Blurred"}' }, { type: 'image', url: 'data:image/png;base64,iVBO' },
  ]);
});

test('an image or audio answer is refused with a 400, since the wallet answers in text only', () => {
  for (const modality of ['IMAGE', 'AUDIO']) {
    const generationConfig = { responseModalities: ['TEXT', modality] };
    assert.throws(() => geminiContents.read({ contents: QUESTION, generationConfig }, URL_GENERATE), {
      status: 400, message: `AI Wallet does not take answers in ${modality.toLowerCase()}; ask for TEXT only`,
    });
  }
  const generationConfig = { responseModalities: ['TEXT'] };
  const read = geminiContents.read({ contents: QUESTION, generationConfig }, URL_GENERATE).request;
  assert.deepEqual(read.messages, [{ role: 'user', content: 'Find me a book' }]);
});

test('an error has Google\'s shape and status, and a stream reports it as an event of the same shape', () => {
  const error = new WalletRequestError('Overloaded', 503);
  const shape = { error: { code: 503, message: 'Overloaded', status: 'UNAVAILABLE' } };
  assert.deepEqual(geminiContents.error(error), shape);
  assert.deepEqual(geminiContents.streamError?.(error), { data: shape });
  const unknown = new WalletRequestError('The answer stopped', 502);
  assert.deepEqual(geminiContents.streamError?.(unknown), {
    data: { error: { code: 502, message: 'The answer stopped', status: 'INTERNAL' } },
  });
});

test('the parts of the system instruction reach the model as paragraphs, so instructions do not run together', () => {
  const { request } = geminiContents.read({
    systemInstruction: { parts: [{ text: 'Answer in French.' }, { text: 'Keep it under 20 words.' }] },
    contents: QUESTION,
  }, URL_GENERATE);
  assert.deepEqual(request.messages[0], { role: 'system', content: 'Answer in French.\n\nKeep it under 20 words.' });
});

test('consecutive model contents are one answer, as a chat keeps a streamed answer in one content per chunk', () => {
  const { request } = geminiContents.read({
    contents: [
      ...QUESTION,
      { role: 'model', parts: [{ text: 'Let me ' }] },
      { role: 'model', parts: [{ text: 'look.' }] },
      { role: 'model', parts: [{ functionCall: { name: 'search', args: { genre: 'novel' } } }] },
      { role: 'user', parts: [{ functionResponse: { name: 'search', response: { title: 'Dune' } } }] },
      { role: 'model', parts: [{ text: 'Dune.' }] },
      { role: 'model', parts: [{ text: '' }] },
    ],
  }, URL_GENERATE);
  assert.deepEqual(request.messages, [
    { role: 'user', content: 'Find me a book' },
    {
      role: 'assistant',
      content: 'Let me look.',
      toolCalls: [{ id: 'call_1', name: 'search', arguments: { genre: 'novel' } }],
    },
    { role: 'tool', toolCallId: 'call_1', name: 'search', content: '{"title":"Dune"}' },
    { role: 'assistant', content: 'Dune.' },
  ]);
});

// The AI SDK's google() models send each text part of a tool's result as a function response of its own for a Gemini 2
// model, all answering the same call, with the parts' media in between.
test('function responses that answer the same call read as one result, a response to a line', () => {
  const piece = (content: string) => ({ functionResponse: { id: 'c1', name: 'search', response: { content } } });
  const { request } = geminiContents.read({
    contents: [
      ...QUESTION,
      { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'search', args: { q: 'Dune' } } }] },
      { role: 'user', parts: [
        piece('Dune, 12 EUR'), { inlineData: { mimeType: 'image/png', data: 'iVBO' } }, piece('Dune Messiah, 10 EUR'),
      ] },
    ],
  }, URL_GENERATE);
  assert.deepEqual(request.messages.slice(2), [
    {
      role: 'tool', toolCallId: 'c1', name: 'search',
      content: '{"content":"Dune, 12 EUR"}\n{"content":"Dune Messiah, 10 EUR"}',
    },
    { role: 'user', content: [{ type: 'image', url: 'data:image/png;base64,iVBO' }] },
  ]);
});

test('a response without an id answers an open call of its name only, and a call answered before stays shut', () => {
  const piece = (title: string) => ({ functionResponse: { name: 'search', response: { title } } });
  const call = { role: 'model', parts: [{ functionCall: { name: 'search', args: {} } }] };
  const refusal = { status: 400, message: 'A function response answers search, which no open call made' };
  const contents = [...QUESTION, call, { role: 'user', parts: [piece('Dune')] }];
  assert.deepEqual(geminiContents.read({ contents }, URL_GENERATE).request.messages.at(-1), {
    role: 'tool', toolCallId: 'call_1', name: 'search', content: '{"title":"Dune"}',
  });
  const pieces = [...QUESTION, call, { role: 'user', parts: [piece('Dune'), piece('Emma')] }];
  assert.throws(() => geminiContents.read({ contents: pieces }, URL_GENERATE), refusal);
  const late = [
    ...contents, { role: 'model', parts: [{ text: 'Two books.' }] }, { role: 'user', parts: [piece('Ulysses')] },
  ];
  assert.throws(() => geminiContents.read({ contents: late }, URL_GENERATE), refusal);
});

// Two parallel calls of one name, each answered in two pieces. Joined by name, call 1 got only its first piece and
// call 2 got the three others, so the model read a Dune price as Emma's.
test('pieces join by their call id only, so two parallel calls of one name keep their own results', () => {
  const call = (id?: string) => ({ functionCall: { id, name: 'search', args: {} } });
  const piece = (title: string, id?: string) => ({ functionResponse: { id, name: 'search', response: { title } } });
  const read = (first?: string, second?: string) => geminiContents.read({ contents: [
    ...QUESTION,
    { role: 'model', parts: [call(first), call(second)] },
    { role: 'user', parts: [
      piece('Dune, 12 EUR', first), piece('Dune Messiah, 10 EUR', first),
      piece('Emma, 8 EUR', second), piece('Emma (Penguin), 9 EUR', second),
    ] },
  ] }, URL_GENERATE).request.messages.slice(2);
  assert.deepEqual(read('c1', 'c2'), [
    {
      role: 'tool', toolCallId: 'c1', name: 'search',
      content: '{"title":"Dune, 12 EUR"}\n{"title":"Dune Messiah, 10 EUR"}',
    },
    {
      role: 'tool', toolCallId: 'c2', name: 'search',
      content: '{"title":"Emma, 8 EUR"}\n{"title":"Emma (Penguin), 9 EUR"}',
    },
  ]);
  assert.throws(() => read(), { status: 400, message: 'A function response answers search, which no open call made' });
});

test('a file part whose type, data, name or address is not a text is refused with a 400 that names the field', () => {
  const read = (part: Record<string, unknown>) => geminiContents.read(
    { contents: [{ role: 'user', parts: [{ text: 'What is on this page?' }, part] }] }, URL_GENERATE,
  );
  const refused = (part: Record<string, unknown>, field: string) => assert.throws(() => read(part), {
    status: 400, message: `The field ${field} of the request is not a text`,
  }, JSON.stringify(part));
  for (const mimeType of [7, true, ['image/png'], { type: 'image/png' }]) {
    refused({ inlineData: { mimeType, data: 'iVBO' } }, 'inlineData.mimeType');
    refused({ fileData: { mimeType, fileUri: 'https://example.com/cover.png' } }, 'fileData.mimeType');
  }
  for (const fileUri of [7, ['https://example.com/cover.png'], {}, null, undefined]) {
    refused({ fileData: { mimeType: 'image/png', fileUri } }, 'fileData.fileUri');
    refused({ fileData: { mimeType: 'application/pdf', fileUri } }, 'fileData.fileUri');
  }
  for (const data of [7, ['iVBO'], { toString: null }, null, undefined]) {
    refused({ inlineData: { mimeType: 'image/png', data } }, 'inlineData.data');
  }
  for (const displayName of [7, ['notes.txt'], {}]) {
    refused({ inlineData: { mimeType: 'text/plain', data: 'SGk=', displayName } }, 'inlineData.displayName');
  }
  // A file part of the right shape reads as before.
  const { request } = read({ fileData: { mimeType: 'image/png', fileUri: 'https://example.com/cover.png' } });
  assert.deepEqual(request.messages.at(-1)?.content, [
    { type: 'text', text: 'What is on this page?' }, { type: 'image', url: 'https://example.com/cover.png' },
  ]);
});

test('a calling mode Gemini does not know is refused with a 400 that names it, where the model chose freely', () => {
  const tools = [{ functionDeclarations: [{ name: 'search' }] }];
  const read = (mode: string) => geminiContents.read(
    { contents: QUESTION, tools, toolConfig: { functionCallingConfig: { mode } } },
    URL_GENERATE,
  ).request.options?.toolChoice;
  assert.equal(read('ANY'), 'required');
  assert.equal(read('VALIDATED'), 'auto');
  assert.equal(read('MODE_UNSPECIFIED'), undefined);
  for (const mode of ['REQUIRED', 'constructor']) {
    const refusal = { status: 400, message: `AI Wallet does not take the ${mode} function calling mode` };
    assert.throws(() => read(mode), refusal, mode);
  }
});

// The fastest of five reads of a body, so one pause of the garbage collector or of a loaded machine counts for nothing.
function fastestRead(contents: unknown[]): number {
  let fastest = Infinity;
  for (let run = 0; run < 5; run += 1) {
    fastest = Math.min(fastest, processorTime(() => geminiContents.read({ contents }, URL_GENERATE)));
  }
  return fastest;
}

test('many streamed model chunks merge in linear time, so a follow-up does not pay for each past piece again', () => {
  const answer = 'Dune costs 120 SEK. '.repeat(1600);
  const pieces = 8000;
  const size = answer.length / pieces;
  const texts = Array.from({ length: pieces }, (_, i) => ({ text: answer.slice(i * size, (i + 1) * size) }));
  const question = { role: 'user', parts: [{ text: 'Price?' }] };
  const followUp = { role: 'user', parts: [{ text: 'In stock?' }] };
  const contents = [question, ...texts.map((part) => ({ role: 'model', parts: [part] })), followUp];
  const { request } = geminiContents.read({ contents }, URL_GENERATE);
  assert.deepEqual(request.messages, [
    { role: 'user', content: 'Price?' },
    { role: 'assistant', content: answer },
    { role: 'user', content: 'In stock?' },
  ]);
  assert.equal(contents[1].parts.length, 1);
  // The same answer in one content of 8,000 parts reads in linear time on main too, and the machine's load slows
  // both reads alike. On main, turns() copied every earlier part at each chunk: 8,000 chunks read in 190 to 260 ms
  // on a quiet machine, over 100 times the one content.
  const chunked = fastestRead(contents);
  const whole = fastestRead([question, { role: 'model', parts: texts }, followUp]);
  assert.ok(chunked < whole * 10 + 20, `8,000 chunks: ${chunked.toFixed(1)} ms, one content: ${whole.toFixed(1)} ms`);
});

test('a model content of 200,000 parts after another one is read, where spreading them overflowed the stack', () => {
  const parts = Array.from({ length: 200_000 }, () => ({ text: 'a' }));
  const { request } = geminiContents.read({ contents: [
    { role: 'user', parts: [{ text: 'Price?' }] },
    { role: 'model', parts: [{ text: 'Dune ' }] },
    { role: 'model', parts },
    { role: 'user', parts: [{ text: 'In stock?' }] },
  ] }, URL_GENERATE);
  assert.equal(request.messages[1].content, `Dune ${'a'.repeat(200_000)}`);
});
