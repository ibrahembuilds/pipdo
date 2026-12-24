import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ProviderConfig } from '../../../packages/model-hub/src/config.ts';
import type { ModelInfo } from '../../../packages/model-hub/src/models.ts';
import { screenChoice, screenSettings } from '../src/agent-service.ts';
import { ModelLists } from '../src/model-lists.ts';

const dir = mkdtempSync(join(tmpdir(), 'pipdo-lists-'));
let n = 0;
const make = (answers: Record<string, ModelInfo[] | Error>, file = join(dir, `${++n}`, 'models.json')) => {
  mkdirSync(join(file, '..'), { recursive: true });
  const asked: string[] = [];
  const lists = new ModelLists(file, async (pc) => {
    asked.push(pc.id);
    const a = answers[pc.id];
    if (!a || a instanceof Error) throw a ?? new Error('nothing');
    return a;
  });
  return { lists, asked, file, refresh: (pcs: ProviderConfig[], maxAgeMs = 0) => lists.refresh(pcs, { maxAgeMs, keyFor: () => undefined }) };
};
const claude: ProviderConfig = { id: 'claude', type: 'claude-code' };
const codex: ProviderConfig = { id: 'codex', type: 'codex' };
const sonnet = (v: string): ModelInfo => ({ id: 'sonnet', name: `Sonnet ${v}`, resolved: `claude-sonnet-${v}`, images: true, efforts: ['low', 'high'] });

test('a new release shows up by itself, with its name and a New label', async () => {
  const answers = { claude: [sonnet('5')] };
  const { lists, refresh, file } = make(answers);
  assert.equal(await refresh([claude]), true);
  assert.equal(screenSettings(claude, lists).modelName, 'Sonnet 5');
  assert.equal(screenSettings(claude, lists).models[0]?.isNew, false, 'nothing is new the first time');
  assert.equal(await refresh([claude]), false, 'the same list is not a change');

  answers.claude = [sonnet('6'), { id: 'claude-sonnet-5', name: 'Sonnet 5', resolved: 'claude-sonnet-5', images: true, older: true }];
  assert.equal(await refresh([claude]), true);
  const s = screenSettings(claude, lists);
  assert.equal(s.model, null, 'still automatic');
  assert.equal(s.modelName, 'Sonnet 6', 'and automatic means the newest');
  assert.deepEqual(s.models.map((m) => [m.name, m.isNew, m.older]), [['Sonnet 6', true, false], ['Sonnet 5', false, true]]);

  // Kept on this PC, so the menu is right before the services answer again.
  const again = make({}, file);
  assert.equal(screenSettings(claude, again.lists).modelName, 'Sonnet 6');
});

test('Codex runs its newest model unless you pick one', async () => {
  const { lists, refresh } = make({ codex: [{ id: 'gpt-9', name: 'GPT-9', images: true, isDefault: true, efforts: ['low', 'max'] }, { id: 'gpt-8', name: 'GPT-8', images: true, efforts: ['low'], older: true }, { id: 'gpt-9-text', name: 'Text', images: false }] });
  await refresh([codex]);
  assert.equal(screenChoice(codex, lists).model, 'gpt-9');
  assert.deepEqual(screenSettings(codex, lists).models.map((m) => m.id), ['gpt-9', 'gpt-8'], 'text-only models cannot look at a screen');
  const mine = { ...codex, agentModel: 'gpt-8', agentEffort: 'max' };
  assert.equal(screenChoice(mine, lists).model, 'gpt-8');
  assert.equal(screenChoice(mine, lists).effort, null, 'an effort this model does not take is not sent');
  assert.equal(screenChoice({ ...codex, agentEffort: 'max' }, lists).effort, 'max');
  assert.equal(screenChoice({ ...codex, agentModel: 'gpt-9-text' }, lists).sees, false);
});

test('a free connection never offers or picks a model that costs money', async () => {
  const free: ProviderConfig = { id: 'gemma', type: 'opencode', model: 'x/gemma-4:free', billing: 'free', dataUse: 'may-train' };
  const { lists, refresh } = make({ gemma: [{ id: 'x/pro', name: 'Pro', images: true, free: false }, { id: 'x/other:free', name: 'Other', images: true, free: true }, { id: 'x/gemma-5:free', name: 'Gemma 5', images: true, free: true }, { id: 'x/unknown', name: 'Unknown price', images: true }] });
  await refresh([free]);
  const s = screenSettings(free, lists);
  assert.deepEqual(s.models.map((m) => m.id).sort(), ['x/gemma-5:free', 'x/other:free']);
  assert.equal(s.defaultModel, 'x/gemma-5:free', 'its usual model is gone, so it takes the free one from the same family');
});

test('a service that charges keeps the model you know, even when the list moved on', async () => {
  const paid: ProviderConfig = { id: 'or', type: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/auto', billing: 'per-token' };
  const { lists, refresh } = make({ or: [{ id: 'a/expensive', name: 'A', images: true }] });
  await refresh([paid]);
  assert.equal(screenChoice(paid, lists).model, 'openrouter/auto');
});

test('a local model that can see is found on its own', async () => {
  const ollama: ProviderConfig = { id: 'ollama', type: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:4b', local: true };
  const { lists, refresh } = make({ ollama: [{ id: 'llava:7b', name: 'llava:7b', images: true, free: true }, { id: 'qwen3-vl:8b', name: 'qwen3-vl:8b', images: true, free: true }, { id: 'qwen3:4b', name: 'qwen3:4b', images: false, free: true }] });
  assert.equal(screenChoice(ollama, lists).sees, false);
  await refresh([ollama]);
  assert.equal(screenChoice(ollama, lists).model, 'qwen3-vl:8b');
  assert.equal(screenChoice(ollama, lists).sees, true);
});

test('offline keeps the last list, a fresh list is not asked for again, and one program is asked once', async () => {
  const answers: Record<string, ModelInfo[] | Error> = { claude: [sonnet('5')], a: [sonnet('1')], b: [sonnet('1')] };
  const { lists, refresh, asked, file } = make(answers);
  await refresh([claude]);
  await refresh([claude], 3600_000);
  assert.equal(asked.length, 1);
  answers.claude = new Error('offline');
  assert.equal(await refresh([claude]), false);
  assert.equal(lists.models(claude)[0]?.name, 'Sonnet 5');
  assert.equal(lists.error(claude), 'offline');
  const two: ProviderConfig[] = ['a', 'b'].map((id) => ({ id, type: 'opencode' as const }));
  await refresh(two);
  assert.deepEqual(asked.slice(2), ['a']);
  assert.equal(lists.models(two[1]!).length, 1);
  assert.ok(!/key|token/i.test(Object.keys(JSON.parse(readFileSync(file, 'utf8')) as object).join()), 'only model lists are stored');
  writeFileSync(file, '{broken');
  assert.deepEqual(make({}, file).lists.models(claude), [], 'a damaged file starts over');
});
