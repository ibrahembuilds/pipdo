import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { listModels, parseClaudeModels, parseCodexModels, parseGeminiModels, parseOpenCodeModels, parseOpenRouterModels } from '../src/models.ts';

test('Claude: names, the version behind an alias, and earlier versions', () => {
  const list = parseClaudeModels([
    { value: 'default', resolvedModel: 'claude-opus-9', displayName: 'Default (recommended)' },
    { value: 'opus', resolvedModel: 'claude-opus-9', displayName: 'Opus 9', description: 'For complex work', supportedEffortLevels: ['low', 'high'] },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-9', displayName: 'Sonnet 9' },
    { value: 'claude-opus-8', resolvedModel: 'claude-opus-8', displayName: 'Opus 8', overflow: true },
    { value: 'bad id; rm -rf', displayName: 'Nope' },
    { value: 'opus', displayName: 'Opus again' },
  ]);
  assert.deepEqual(list.map((m) => m.id), ['opus', 'sonnet', 'claude-opus-8'], '"default" repeats another entry; bad ids and repeats are dropped');
  assert.equal(list[0]?.name, 'Opus 9');
  assert.equal(list[0]?.resolved, 'claude-opus-9');
  assert.equal(list[0]?.isDefault, true);
  assert.deepEqual(list[0]?.efforts, ['low', 'high']);
  assert.deepEqual(list[1]?.efforts, [], 'no effort control when the model has none');
  assert.equal(list[2]?.older, true);
  assert.deepEqual(parseClaudeModels(undefined), []);
});

test('Codex: hidden models stay out, "ultra" is not offered, older ones are marked', () => {
  const effort = (...e: string[]) => e.map((reasoningEffort) => ({ reasoningEffort }));
  const list = parseCodexModels([
    { model: 'gpt-9', displayName: 'GPT-9', isDefault: true, inputModalities: ['text', 'image'], supportedReasoningEfforts: effort('low', 'max', 'ultra'), defaultReasoningEffort: 'low' },
    { model: 'gpt-9-text', displayName: 'GPT-9 Text', inputModalities: ['text'] },
    { model: 'gpt-8', displayName: 'GPT-8', description: 'Previous generation model.' },
    { model: 'gpt-7', upgrade: 'gpt-9' },
    { model: 'secret', hidden: true },
  ]);
  assert.deepEqual(list.map((m) => m.id), ['gpt-9', 'gpt-9-text', 'gpt-8', 'gpt-7']);
  assert.deepEqual(list[0]?.efforts, ['low', 'max']);
  assert.equal(list[1]?.images, false);
  assert.deepEqual(list.map((m) => !!m.older), [false, false, true, true]);
});

test('OpenCode: a price that is missing or variable never counts as free', () => {
  const entry = (id: string, cost: object | undefined, image = true) => `${id}\n${JSON.stringify({ name: id, cost, capabilities: { input: { image } }, variants: { high: {}, none: {} } }, null, 2)}`;
  const list = parseOpenCodeModels(
    [entry('opencode/one-free', { input: 0, output: 0 }), entry('openrouter/openrouter/auto', { input: 0, output: 0 }), entry('openrouter/x/y:free', { input: 0, output: 0 }, false), entry('opencode/paid', { input: 1, output: 2 }), entry('opencode/unknown', undefined), 'opencode/broken\n{\n  nope\n}'].join('\n'),
  );
  assert.deepEqual(list.filter((m) => m.free).map((m) => m.id), ['opencode/one-free', 'openrouter/x/y:free']);
  assert.equal(list.length, 5, 'one unreadable entry does not hide the rest');
  assert.equal(list.find((m) => m.id === 'openrouter/x/y:free')?.images, false);
  assert.deepEqual(list[0]?.efforts, ['high']);
});

test('OpenRouter: newest first, prices in words, batch models left out', () => {
  const arch = { input_modalities: ['text', 'image'], output_modalities: ['text'] };
  const list = parseOpenRouterModels([
    { id: 'a/old', name: 'A: Old', created: 10, architecture: arch, pricing: { prompt: '0.000001', completion: '0.0000025' } },
    { id: 'a/new', name: 'A: New', created: 20, architecture: arch, pricing: { prompt: '0.00004', completion: '0.0002' } },
    { id: 'a/new:batch', created: 21, architecture: arch, pricing: { prompt: '1', completion: '1' } },
    { id: 'b/x:free', created: 5, architecture: arch, pricing: { prompt: '0', completion: '0' } },
    { id: 'openrouter/auto', created: 1, architecture: arch, pricing: { prompt: '-1', completion: '-1' } },
    { id: 'c/draws', created: 2, architecture: { input_modalities: ['image'], output_modalities: ['image'] }, pricing: { prompt: '0', completion: '0' } },
  ]);
  assert.deepEqual(list.map((m) => m.id), ['a/new', 'a/old', 'b/x:free', 'c/draws', 'openrouter/auto']);
  assert.equal(list[0]?.note, '$40 in · $200 out per million tokens');
  assert.equal(list[1]?.note, '$1 in · $2.5 out per million tokens');
  assert.deepEqual(list.filter((m) => m.free).map((m) => m.id), ['b/x:free'], 'only a model marked free counts');
  assert.equal(list.find((m) => m.id === 'c/draws')?.images, false);
});

test('Gemini: chat models only, always-newest names first', () => {
  const ids = ['models/gemini-3.1-pro', 'models/gemini-embedding-1', 'models/gemini-flash-latest', 'models/gemini-3-flash-image', 'models/gemma-3', 'models/gemini-4-flash'].map((id) => ({ id }));
  const list = parseGeminiModels(ids);
  assert.deepEqual(list.map((m) => m.id), ['gemini-flash-latest', 'gemini-4-flash', 'gemini-3.1-pro']);
  assert.equal(list[2]?.name, 'Gemini 3.1 Pro');
});

test('a local service says which of its models can see', async () => {
  const caps: Record<string, string[]> = { 'qwen3-vl:8b': ['completion', 'vision', 'thinking'], 'qwen3:4b': ['completion'] };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => (raw += d.toString()));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: Object.keys(caps).map((model) => ({ model, details: { parameter_size: '4B' } })) }));
      res.end(JSON.stringify({ capabilities: caps[(JSON.parse(raw) as { model: string }).model] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const list = await listModels({ id: 'ollama', type: 'openai-compatible', baseUrl, local: true }, { workDir: tmpdir() });
    assert.deepEqual(list.map((m) => [m.id, m.images]), [['qwen3-vl:8b', true], ['qwen3:4b', false]]);
  } finally {
    server.close();
  }
});

test('a key goes to its own service only, never along with OpenRouter’s public list', async () => {
  const sent: [string, string | null][] = [];
  const fake = (async (url: string, init: RequestInit) => {
    sent.push([url, new Headers(init.headers).get('authorization')]);
    return new Response(JSON.stringify({ data: [{ id: 'models/gemini-9-flash' }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const o = { workDir: tmpdir(), key: 'test-key-123', fetch: fake };
  await listModels({ id: 'g', type: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' }, o);
  await listModels({ id: 'o', type: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' }, o);
  assert.equal(sent[0]?.[1], 'Bearer test-key-123');
  assert.equal(sent[1]?.[1], null);
});
