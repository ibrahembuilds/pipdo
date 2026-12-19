import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseJsonObject } from '../src/json.ts';
import { UsageLedger, withLedger } from '../src/ledger.ts';
import { checkPolicy, CLIENT_DEFAULT_POLICY } from '../src/policy.ts';
import { exeFromShim, MIN_EXE_BYTES, resolveExecutable } from '../src/process.ts';
import { parseClaudeJson } from '../src/providers/claude-code.ts';
import { parseCodexEvents } from '../src/providers/codex.ts';
import { createOpenAICompatible } from '../src/providers/openai-compatible.ts';
import { parseOpenCodeEvents } from '../src/providers/opencode.ts';
import type { Provider, ProviderInfo } from '../src/types.ts';

test('parseJsonObject finds JSON in fences, prose and nested braces', () => {
  assert.deepEqual(parseJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonObject('Sure! Here it is: {"a":{"b":"x}y"}} hope that helps'), { a: { b: 'x}y' } });
  assert.equal(parseJsonObject('no json here'), undefined);
  assert.equal(parseJsonObject('[1,2]'), undefined);
});

const info = (over: Partial<ProviderInfo>): ProviderInfo => ({
  id: 'p',
  label: 'p',
  kind: 'chat-api',
  billing: 'subscription',
  dataUse: 'standard',
  leavesDevice: true,
  model: 'm',
  ...over,
});

test('policy: local-only, paid, may-train and allow-list rules', () => {
  const local = { ...CLIENT_DEFAULT_POLICY, mode: 'local-only' as const };
  assert.equal(checkPolicy(info({}), local).ok, false);
  assert.equal(checkPolicy(info({ leavesDevice: false, billing: 'local', dataUse: 'on-device' }), local).ok, true);
  assert.equal(checkPolicy(info({ billing: 'per-token' }), CLIENT_DEFAULT_POLICY).ok, false);
  assert.equal(checkPolicy(info({ billing: 'free', dataUse: 'may-train' }), CLIENT_DEFAULT_POLICY).ok, false);
  assert.equal(checkPolicy(info({}), CLIENT_DEFAULT_POLICY).ok, true);
  assert.equal(checkPolicy(info({ id: 'x' }), { ...CLIENT_DEFAULT_POLICY, allowedProviders: ['y'] }).ok, false);
});

test('ledger records calls and enforces the subscription daily cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-ledger-'));
  const ledger = new UsageLedger(join(dir, 'usage.json'));
  const base: Provider = {
    ...info({ id: 'sub', billing: 'subscription' }),
    async available() {
      return { ok: true, detail: '' };
    },
    async ask() {
      return { providerId: 'sub', model: 'm', text: 'ok', ms: 1, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
  const capped = withLedger(base, ledger, 2);
  await capped.ask({ prompt: 'a' });
  await capped.ask({ prompt: 'b' });
  await assert.rejects(capped.ask({ prompt: 'c' }), /daily cap of 2/);
  assert.equal(ledger.get('sub').calls, 2);
  assert.equal(ledger.get('sub').inputTokens, 20);
  // Saved to disk and reloaded.
  assert.equal(new UsageLedger(join(dir, 'usage.json')).get('sub').calls, 2);
});

test('resolveExecutable skips stub binaries and follows npm .cmd shims', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-exe-'));
  writeFileSync(join(dir, 'tool.exe'), 'tiny');
  mkdirSync(join(dir, 'node_modules', 'pkg', 'bin'), { recursive: true });
  const real = join(dir, 'node_modules', 'pkg', 'bin', 'tool.exe');
  writeFileSync(real, Buffer.alloc(MIN_EXE_BYTES + 1));
  writeFileSync(join(dir, 'tool.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\pkg\\bin\\tool.exe"   %*\r\n');
  assert.equal(exeFromShim(join(dir, 'tool.cmd')), real);
  const r = resolveExecutable('tool', { dirs: [dir] });
  assert.equal(r.path, real);
  assert.match(r.notes[0] ?? '', /only 4 bytes/);
});

test('parseClaudeJson picks the main model and sums cached input', () => {
  const out = JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'OK',
    total_cost_usd: 0.02,
    usage: { input_tokens: 2, cache_read_input_tokens: 600, cache_creation_input_tokens: 2700, output_tokens: 79 },
    // Real case: on a one-word reply the helper model wrote MORE output than the main model.
    modelUsage: {
      'small-model': { inputTokens: 1240, outputTokens: 20, costUSD: 0.000134 },
      'big-model': { inputTokens: 2, outputTokens: 4, cacheReadInputTokens: 649, cacheCreationInputTokens: 2783, costUSD: 0.024 },
    },
  });
  const r = parseClaudeJson('claude', out);
  assert.equal(r.text, 'OK');
  assert.equal(r.model, 'big-model');
  assert.equal(r.usage.inputTokens, 3302);
  assert.throws(() => parseClaudeJson('claude', JSON.stringify({ subtype: 'error_max_turns', is_error: true })), /reported an error/);
  assert.throws(() => parseClaudeJson('claude', 'not json'), /did not return JSON/);
});

test('parseCodexEvents reads the final message, usage and errors', () => {
  const lines = [
    'banner line',
    JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
    JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'Hello' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 50, output_tokens: 7 } }),
  ].join('\n');
  const r = parseCodexEvents(lines);
  assert.equal(r.lastMessage, 'Hello');
  assert.equal(r.usage.inputTokens, 100);
  assert.equal(r.usage.outputTokens, 7);
  assert.equal(parseCodexEvents(JSON.stringify({ type: 'turn.failed', error: { message: 'quota' } })).error, 'quota');
});

test('parseOpenCodeEvents joins text parts and reads tokens (real event shape)', () => {
  const lines = [
    '{"type":"step_start","part":{"type":"step-start"}}',
    '{"type":"text","part":{"type":"text","text":"O"}}',
    '{"type":"text","part":{"type":"text","text":"K"}}',
    '{"type":"step_finish","part":{"type":"step-finish","tokens":{"total":18136,"input":16341,"output":3,"reasoning":0,"cache":{"write":0,"read":1792}},"cost":0}}',
  ].join('\n');
  const r = parseOpenCodeEvents(lines);
  assert.equal(r.text, 'OK');
  assert.equal(r.usage.inputTokens, 16341 + 1792);
  assert.equal(r.usage.outputTokens, 3);
  assert.equal(r.usage.costUsd, 0);
});

test('openai-compatible adapter sends system + user, JSON mode, and reads usage', async () => {
  let seen: { url: string; body: Record<string, unknown>; auth?: string } | undefined;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = { url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).authorization };
    return new Response(JSON.stringify({ model: 'm1', choices: [{ message: { content: ' hi ' } }], usage: { prompt_tokens: 5, completion_tokens: 1, cost: 0.001 } }), { status: 200 });
  }) as unknown as typeof fetch;
  process.env.HUB_TEST_KEY = 'k-123';
  const p = createOpenAICompatible({ id: 'or', baseUrl: 'https://example.test/v1/', model: 'm1', apiKeyEnv: 'HUB_TEST_KEY', fetchImpl });
  const r = await p.ask({ prompt: 'hello', system: 'be brief', json: true });
  assert.equal(seen?.url, 'https://example.test/v1/chat/completions');
  assert.equal(seen?.auth, 'Bearer k-123');
  assert.deepEqual(seen?.body.messages, [
    { role: 'system', content: 'be brief' },
    { role: 'user', content: 'hello' },
  ]);
  assert.deepEqual(seen?.body.response_format, { type: 'json_object' });
  assert.equal(r.text, 'hi');
  assert.equal(r.usage?.costUsd, 0.001);
  assert.equal(p.leavesDevice, true);
  delete process.env.HUB_TEST_KEY;
  await assert.rejects(p.ask({ prompt: 'x' }), /missing HUB_TEST_KEY/);
});

test('local openai-compatible providers never leave the device', () => {
  const p = createOpenAICompatible({ id: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:4b', local: true });
  assert.equal(p.leavesDevice, false);
  assert.equal(p.billing, 'local');
  assert.equal(p.dataUse, 'on-device');
});
