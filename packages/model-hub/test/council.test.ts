import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aggregate, councilReport, isLimitError, runCouncil, validRanking } from '../src/council.ts';
import type { AskRequest, Provider } from '../src/types.ts';

type Handler = (req: AskRequest) => string | Promise<string>;

function fake(id: string, onAnswer: Handler, onReview?: Handler, onChair?: Handler): Provider & { prompts: AskRequest[] } {
  const prompts: AskRequest[] = [];
  return {
    id,
    label: id,
    kind: 'chat-api',
    billing: 'free',
    dataUse: 'standard',
    leavesDevice: false,
    model: `${id}-model`,
    prompts,
    async available() {
      return { ok: true, detail: 'fake' };
    },
    async ask(req) {
      prompts.push(req);
      const isReview = req.json === true;
      const isChair = req.system?.includes('chairman') ?? false;
      const h = isChair ? onChair : isReview ? onReview : onAnswer;
      if (!h) throw new Error(`${id} has no handler for this stage`);
      const text = await h(req);
      return { providerId: id, model: `${id}-model`, text, ms: 5 };
    },
  };
}

const rankB = () => '```json\n{"ranking":["B","A","C"],"notes":{"B":"most complete"},"risks":["A skips verification"]}\n```';

test('full council: answers, anonymous reviews, Borda winner, chairman synthesis', async () => {
  const a = fake('alpha', () => 'answer from alpha', rankB);
  const b = fake('beta', () => 'answer from beta', rankB);
  const c = fake('gamma', () => 'answer from gamma', () => '{"ranking":["A","B","C"],"notes":{},"risks":[]}');
  const chair = fake('chair', () => 'x', undefined, () => 'FINAL');
  const r = await runCouncil({ question: 'Q?', seats: [a, b, c], chairman: chair, random: () => 0.5 });

  assert.equal(r.answers.length, 3);
  assert.equal(r.reviews.filter((x) => x.ok).length, 3);
  // B: 2+2+1 = 5, A: 1+1+2 = 4, C: 0
  assert.equal(r.winner?.label, 'B');
  assert.equal(r.winner?.providerId, 'beta');
  assert.equal(r.scores[0]?.borda, 5);
  assert.ok(Math.abs((r.disagreement ?? -1) - 1 / 3) < 1e-9);
  assert.deepEqual(r.final, { providerId: 'chair', text: 'FINAL', ms: 5, fallback: false });

  // Reviewers never see which model wrote which answer.
  for (const p of [a, b, c]) {
    const reviewPrompt = p.prompts.find((x) => x.json)?.prompt ?? '';
    assert.ok(reviewPrompt.includes('answer from alpha'));
    assert.ok(!/alpha-model|beta-model|gamma-model|"alpha"|"beta"|"gamma"/.test(reviewPrompt));
  }
  // The chairman sees the ranking and the reviewers' risks.
  const chairPrompt = chair.prompts[0]?.prompt ?? '';
  assert.ok(chairPrompt.includes('A skips verification'));
  assert.ok(chairPrompt.includes('1. B'));
});

test('a seat that fails in stage 1 drops out and the council continues', async () => {
  const a = fake('alpha', () => 'ok a', () => '{"ranking":["A","B"]}');
  const bad = fake('broken', () => {
    throw new Error('boom');
  });
  const c = fake('gamma', () => 'ok c', () => '{"ranking":["B","A"]}');
  const chair = fake('chair', () => 'x', undefined, () => 'FINAL');
  const r = await runCouncil({ question: 'Q', seats: [a, bad, c], chairman: chair });
  assert.equal(r.answers.length, 2);
  assert.deepEqual(r.answers.map((x) => x.providerId), ['alpha', 'gamma']);
  assert.equal(r.failures[0]?.providerId, 'broken');
  assert.equal(bad.prompts.filter((x) => x.json).length, 0, 'a failed seat does not review');
  assert.equal(r.disagreement, 0.5);
});

test('a single answer skips review and becomes the final answer', async () => {
  const a = fake('alpha', () => 'only one');
  const chair = fake('chair', () => 'x');
  const r = await runCouncil({ question: 'Q', seats: [a], chairman: chair });
  assert.equal(r.reviews.length, 0);
  assert.equal(r.disagreement, null);
  assert.equal(r.final?.text, 'only one');
  assert.equal(r.final?.fallback, true);
  assert.equal(chair.prompts.length, 0);
});

test('an invalid ranking is excluded from the score', async () => {
  const a = fake('alpha', () => 'a', () => 'I think A is best.');
  const b = fake('beta', () => 'b', () => '{"ranking":["B","A"]}');
  const chair = fake('chair', () => 'x', undefined, () => 'FINAL');
  const r = await runCouncil({ question: 'Q', seats: [a, b], chairman: chair });
  assert.equal(r.reviews.find((x) => x.reviewerId === 'alpha')?.ok, false);
  assert.equal(r.winner?.label, 'B');
  assert.equal(r.disagreement, 0);
  assert.ok(r.failures.some((f) => f.stage === 'review' && f.providerId === 'alpha'));
});

test('if the chairman fails, the best-ranked answer is used', async () => {
  const a = fake('alpha', () => 'a text', () => '{"ranking":["B","A"]}');
  const b = fake('beta', () => 'b text', () => '{"ranking":["B","A"]}');
  const chair = fake('chair', () => 'x', undefined, () => {
    throw new Error('chair down');
  });
  const r = await runCouncil({ question: 'Q', seats: [a, b], chairman: chair });
  assert.equal(r.final?.text, 'b text');
  assert.equal(r.final?.fallback, true);
  assert.ok(councilReport(r).includes('fallback'));
});

test('a seat that hits a usage limit is benched and another seat chairs', async () => {
  // The real failure from the first live council: Claude answered, then hit its 5-hour limit.
  const limit = () => {
    throw new Error("[claude] Claude Code reported an error: You've hit your 5-hour limit · resets 5:20pm");
  };
  const claude = fake('claude', () => 'claude answer', limit, limit);
  const codex = fake('codex', () => 'codex answer', () => '{"ranking":["B","A"]}', () => 'CODEX FINAL');
  const r = await runCouncil({ question: 'Q', seats: [claude, codex], chairman: claude });
  assert.equal(r.final?.providerId, 'codex');
  assert.equal(r.final?.text, 'CODEX FINAL');
  assert.equal(r.final?.fallback, false);
  assert.equal(claude.prompts.filter((p) => p.system?.includes('chairman')).length, 0, 'benched seat is not asked to chair');
  assert.equal(r.failures.filter((f) => f.providerId === 'claude').length, 1);
});

test('a non-limit chairman failure falls through to the next seat', async () => {
  const a = fake('alpha', () => 'a', () => '{"ranking":["A","B"]}', () => {
    throw new Error('network blip');
  });
  const b = fake('beta', () => 'b', () => '{"ranking":["A","B"]}', () => 'BETA FINAL');
  const r = await runCouncil({ question: 'Q', seats: [a, b], chairman: a });
  assert.equal(r.final?.providerId, 'beta');
  assert.equal(r.final?.text, 'BETA FINAL');
});

test('isLimitError recognises subscription and API limits', () => {
  assert.ok(isLimitError("You've hit your 5-hour limit · resets 5:20pm"));
  assert.ok(isLimitError('google/gemma is temporarily rate-limited upstream'));
  assert.ok(isLimitError('HTTP 429'));
  assert.ok(isLimitError('daily cap of 60 subscription calls reached'));
  assert.ok(!isLimitError('exit code 1'));
});

test('every seat failing is an error', async () => {
  const bad = fake('broken', () => {
    throw new Error('down');
  });
  await assert.rejects(runCouncil({ question: 'Q', seats: [bad], chairman: bad }), /Every seat failed/);
});

test('validRanking needs every label exactly once', () => {
  assert.deepEqual(validRanking(['b', 'Response A'], ['A', 'B']), ['B', 'A']);
  assert.equal(validRanking(['A', 'A'], ['A', 'B']), undefined);
  assert.equal(validRanking(['A'], ['A', 'B']), undefined);
  assert.equal(validRanking('A,B', ['A', 'B']), undefined);
});

test('aggregate breaks ties by first-place votes, then answer order', () => {
  const answers = ['A', 'B'].map((label, i) => ({ label, providerId: `p${i}`, model: 'm', text: '', ms: 0 }));
  const review = (ranking: string[]) => ({ reviewerId: 'r', ok: true, ranking, risks: [], notes: {}, presentedOrder: [], raw: '', ms: 0 });
  const tie = aggregate(answers, [review(['A', 'B']), review(['B', 'A'])]);
  assert.equal(tie.winner?.label, 'A');
  assert.equal(tie.disagreement, 0.5);
});
