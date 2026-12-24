import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { agentEffort, ChatApiBrain, EFFORTS } from '../src/brains.ts';

test('effort is only passed on when the service takes that level', () => {
  assert.equal(agentEffort({ id: 'c', type: 'claude-code', agentEffort: 'xhigh' }), 'xhigh');
  assert.equal(agentEffort({ id: 'c', type: 'claude-code', agentEffort: 'minimal' }), null, 'Claude has no minimal level');
  assert.equal(agentEffort({ id: 'x', type: 'codex', agentEffort: 'ultra' }), null, 'Codex has no such level');
  assert.equal(agentEffort({ id: 'o', type: 'opencode', agentEffort: 'high' }), 'high');
  assert.equal(agentEffort({ id: 'g', type: 'openai-compatible' }), null);
  for (const levels of Object.values(EFFORTS)) assert.ok(levels.length >= 3);
});

test('a chat API gets reasoning_effort only when an effort is set', async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: {"choices":[{"delta":{"content":"done \\"ok\\""}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const shot = { mime: 'image/jpeg' as const, data: 'AAAA', w: 10, h: 10 };
  try {
    for (const effort of ['high', null]) {
      const b = new ChatApiBrain({ id: 'local', baseUrl: base, model: 'qwen2.5vl:7b', effort, key: () => undefined, system: 'test' });
      assert.equal(b.effort, effort);
      const out = await b.turn('look', shot, () => {}, new AbortController().signal);
      assert.equal(out.text, 'done "ok"');
    }
  } finally {
    server.close();
  }
  assert.equal(bodies[0]?.reasoning_effort, 'high');
  assert.equal(bodies[0]?.max_tokens, 4000, 'room to think');
  assert.equal('reasoning_effort' in (bodies[1] ?? {}), false);
  assert.equal(bodies[1]?.max_tokens, 600);
});
