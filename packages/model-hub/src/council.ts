import { parseJsonObject } from './json.ts';
import type { Provider } from './types.ts';

export interface CouncilEvent {
  stage: 'answer' | 'review' | 'chair';
  providerId: string;
  status: 'start' | 'done' | 'fail';
  ms?: number;
  error?: string;
}

export interface CouncilOptions {
  question: string;
  /** Background material every seat should read, e.g. a design brief. */
  context?: string;
  seats: Provider[];
  chairman: Provider;
  /** Per call. */
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (e: CouncilEvent) => void;
  /** Injected in tests for a fixed shuffle. */
  random?: () => number;
}

export interface SeatAnswer {
  label: string;
  providerId: string;
  model: string;
  text: string;
  ms: number;
}

export interface SeatReview {
  reviewerId: string;
  ok: boolean;
  ranking: string[];
  risks: string[];
  notes: Record<string, string>;
  presentedOrder: string[];
  raw: string;
  ms: number;
}

export interface Score {
  label: string;
  providerId: string;
  borda: number;
  firstPlaceVotes: number;
}

export interface CouncilResult {
  question: string;
  context?: string;
  startedAt: string;
  finishedAt: string;
  answers: SeatAnswer[];
  reviews: SeatReview[];
  scores: Score[];
  winner?: Score;
  /** Share of valid reviewers whose #1 differs from the overall winner. null when there was no review. */
  disagreement: number | null;
  final: { providerId: string; text: string; ms: number; fallback: boolean } | null;
  failures: { stage: CouncilEvent['stage']; providerId: string; error: string }[];
}

const SEAT_SYSTEM =
  'You are one member of a council of AI models advising on a decision. Answer independently. ' +
  'Be concrete and practical, name trade-offs and risks, and keep it well structured and under about 900 words.';

const REVIEW_SYSTEM =
  'You review anonymous answers from other AI models. Judge correctness, practicality, risks and what is missing. ' +
  'Be strict and fair; do not guess which model wrote which answer.';

const CHAIR_SYSTEM =
  'You are the chairman of an AI council. Write the single best final answer for the user. ' +
  'Use the strongest points from all responses, fix the errors reviewers found, drop weak ideas, ' +
  'and state plainly any real disagreement the user must decide. Do not mention the council process or response letters.';

/** Usage-limit and rate-limit errors: the provider will not recover within this council, so bench it. */
export function isLimitError(message: string): boolean {
  return /hit your .*limit|usage limit|rate.?limit|too many requests|\b429\b|quota|daily cap/i.test(message);
}

function withContext(question: string, context?: string): string {
  return context ? `<context>\n${context}\n</context>\n\n<question>\n${question}\n</question>` : question;
}

function shuffled<T>(items: T[], random: () => number): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

export function reviewPrompt(question: string, context: string | undefined, answers: SeatAnswer[], order: string[]): string {
  const byLabel = new Map(answers.map((a) => [a.label, a]));
  const blocks = order.map((l) => `<response id="${l}">\n${byLabel.get(l)?.text ?? ''}\n</response>`).join('\n\n');
  const labels = answers.map((a) => `"${a.label}"`).join(', ');
  return (
    `${withContext(question, context)}\n\nHere are ${answers.length} anonymous responses to the question above.\n\n${blocks}\n\n` +
    'Evaluate every response. Then return ONLY a JSON object with exactly these keys:\n' +
    `{"ranking": [best to worst, using each of ${labels} exactly once], ` +
    '"notes": {"<id>": "one sentence on its main strength or flaw"}, ' +
    '"risks": ["specific mistakes or risks found in any response"]}'
  );
}

/** Keep a ranking only if it names every label exactly once. */
export function validRanking(raw: unknown, labels: string[]): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const r = raw.map((x) => String(x).trim().replace(/^Response\s+/i, '').toUpperCase());
  if (r.length !== labels.length) return undefined;
  const set = new Set(r);
  if (set.size !== labels.length || !labels.every((l) => set.has(l))) return undefined;
  return r;
}

/** Borda count: in a ranking of n, 1st gets n-1 points, last gets 0. */
export function aggregate(answers: SeatAnswer[], reviews: SeatReview[]): { scores: Score[]; winner?: Score; disagreement: number | null } {
  const scores = new Map<string, Score>(answers.map((a) => [a.label, { label: a.label, providerId: a.providerId, borda: 0, firstPlaceVotes: 0 }]));
  const valid = reviews.filter((r) => r.ok);
  for (const r of valid) {
    const n = r.ranking.length;
    r.ranking.forEach((label, i) => {
      const s = scores.get(label);
      if (!s) return;
      s.borda += n - 1 - i;
      if (i === 0) s.firstPlaceVotes++;
    });
  }
  const order = answers.map((a) => a.label);
  const sorted = [...scores.values()].sort(
    (a, b) => b.borda - a.borda || b.firstPlaceVotes - a.firstPlaceVotes || order.indexOf(a.label) - order.indexOf(b.label),
  );
  if (!valid.length) return { scores: sorted, winner: sorted[0], disagreement: null };
  const winner = sorted[0];
  const agree = valid.filter((r) => r.ranking[0] === winner?.label).length;
  return { scores: sorted, winner, disagreement: 1 - agree / valid.length };
}

export function chairPrompt(question: string, context: string | undefined, answers: SeatAnswer[], reviews: SeatReview[], scores: Score[], disagreement: number | null): string {
  const blocks = answers.map((a) => `<response id="${a.label}">\n${a.text}\n</response>`).join('\n\n');
  const ranking = scores.map((s, i) => `${i + 1}. ${s.label} (score ${s.borda}, first-place votes ${s.firstPlaceVotes})`).join('\n');
  const risks = [...new Set(reviews.filter((r) => r.ok).flatMap((r) => r.risks))].slice(0, 30);
  const notes = reviews
    .filter((r) => r.ok)
    .flatMap((r) => Object.entries(r.notes).map(([l, n]) => `- ${l}: ${n}`))
    .slice(0, 40);
  const dis = disagreement === null ? 'not measured' : `${Math.round(disagreement * 100)}% of reviewers preferred a different response than the winner`;
  return (
    `${withContext(question, context)}\n\n${blocks}\n\n<peer_review>\nCombined ranking:\n${ranking}\n\nDisagreement: ${dis}\n\n` +
    `Reviewer notes:\n${notes.join('\n') || '(none)'}\n\nRisks reviewers found:\n${risks.map((r) => `- ${r}`).join('\n') || '(none)'}\n</peer_review>\n\n` +
    'Write the final answer to the question now.'
  );
}

export interface ChairOptions {
  question: string;
  context?: string;
  answers: SeatAnswer[];
  reviews: SeatReview[];
  scores: Score[];
  disagreement: number | null;
  /** Tried in order until one succeeds. */
  chairs: Provider[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (e: CouncilEvent) => void;
}

/**
 * Stage 3 on its own: try each chair in order. If all fail, fall back to the best-ranked answer.
 * Also used to re-run only the synthesis from a saved transcript.
 */
export async function runChair(o: ChairOptions): Promise<{ final: CouncilResult['final']; failures: CouncilResult['failures'] }> {
  const emit = o.onEvent ?? (() => {});
  const failures: CouncilResult['failures'] = [];
  if (o.answers.length === 1) {
    const only = o.answers[0] as SeatAnswer;
    return { final: { providerId: only.providerId, text: only.text, ms: 0, fallback: true }, failures };
  }
  const prompt = chairPrompt(o.question, o.context, o.answers, o.reviews, o.scores, o.disagreement);
  for (const chair of o.chairs) {
    emit({ stage: 'chair', providerId: chair.id, status: 'start' });
    try {
      const r = await chair.ask({ prompt, system: CHAIR_SYSTEM, timeoutMs: o.timeoutMs, signal: o.signal });
      emit({ stage: 'chair', providerId: chair.id, status: 'done', ms: r.ms });
      return { final: { providerId: chair.id, text: r.text, ms: r.ms, fallback: false }, failures };
    } catch (e) {
      const error = (e as Error).message;
      emit({ stage: 'chair', providerId: chair.id, status: 'fail', error });
      failures.push({ stage: 'chair', providerId: chair.id, error });
      if (o.signal?.aborted) break;
    }
  }
  const bestLabel = o.scores[0]?.label;
  const best = o.answers.find((a) => a.label === bestLabel) ?? o.answers[0];
  return { final: best ? { providerId: best.providerId, text: best.text, ms: 0, fallback: true } : null, failures };
}

/**
 * Council mode.
 * Stage 1: every seat answers alone, in parallel.
 * Stage 2: every seat ranks all answers, anonymised as A, B, C in a shuffled order.
 * Stage 3: the chairman writes the final answer from the answers and the review.
 * Seats that fail drop out. A seat that hits a usage or rate limit sits out every later stage.
 * If the chairman fails, the other seats are tried as chairman, best-ranked first.
 * A council never grants permissions; its output still goes through the verifier.
 */
export async function runCouncil(opts: CouncilOptions): Promise<CouncilResult> {
  const startedAt = new Date().toISOString();
  const random = opts.random ?? Math.random;
  const emit = opts.onEvent ?? (() => {});
  const failures: CouncilResult['failures'] = [];
  const benched = new Set<string>();
  const noteFailure = (stage: CouncilEvent['stage'], providerId: string, error: string) => {
    failures.push({ stage, providerId, error });
    if (isLimitError(error)) benched.add(providerId);
  };
  const timeoutMs = opts.timeoutMs;
  if (!opts.seats.length) throw new Error('A council needs at least one seat.');

  // Stage 1
  const stage1 = await Promise.allSettled(
    opts.seats.map(async (p) => {
      emit({ stage: 'answer', providerId: p.id, status: 'start' });
      try {
        const r = await p.ask({ prompt: withContext(opts.question, opts.context), system: SEAT_SYSTEM, timeoutMs, signal: opts.signal });
        emit({ stage: 'answer', providerId: p.id, status: 'done', ms: r.ms });
        return r;
      } catch (e) {
        const error = (e as Error).message;
        emit({ stage: 'answer', providerId: p.id, status: 'fail', error });
        noteFailure('answer', p.id, error);
        throw e;
      }
    }),
  );
  const answers: SeatAnswer[] = [];
  stage1.forEach((s, i) => {
    if (s.status === 'fulfilled') {
      answers.push({ label: String.fromCharCode(65 + answers.length), providerId: opts.seats[i]?.id ?? '?', model: s.value.model, text: s.value.text, ms: s.value.ms });
    }
  });
  if (!answers.length) throw new Error(`Every seat failed: ${failures.map((f) => `${f.providerId}: ${f.error}`).join(' | ')}`);

  // Stage 2 (only seats that answered review, and only when there is something to compare)
  const reviews: SeatReview[] = [];
  if (answers.length >= 2) {
    const labels = answers.map((a) => a.label);
    const reviewers = opts.seats.filter((p) => answers.some((a) => a.providerId === p.id) && !benched.has(p.id));
    const stage2 = await Promise.allSettled(
      reviewers.map(async (p) => {
        const order = shuffled(labels, random);
        emit({ stage: 'review', providerId: p.id, status: 'start' });
        try {
          const r = await p.ask({ prompt: reviewPrompt(opts.question, opts.context, answers, order), system: REVIEW_SYSTEM, json: true, timeoutMs, signal: opts.signal });
          const parsed = parseJsonObject(r.text);
          const ranking = validRanking(parsed?.ranking, labels);
          const risks = Array.isArray(parsed?.risks) ? parsed.risks.map(String).slice(0, 15) : [];
          const notesRaw = parsed?.notes && typeof parsed.notes === 'object' ? (parsed.notes as Record<string, unknown>) : {};
          const notes: Record<string, string> = {};
          for (const [k, v] of Object.entries(notesRaw)) {
            const key = k.trim().toUpperCase();
            if (labels.includes(key)) notes[key] = String(v);
          }
          const review: SeatReview = { reviewerId: p.id, ok: !!ranking, ranking: ranking ?? [], risks, notes, presentedOrder: order, raw: r.text, ms: r.ms };
          emit({ stage: 'review', providerId: p.id, status: ranking ? 'done' : 'fail', ms: r.ms, error: ranking ? undefined : 'ranking was not valid JSON' });
          if (!ranking) failures.push({ stage: 'review', providerId: p.id, error: 'ranking was not valid JSON' });
          return review;
        } catch (e) {
          const error = (e as Error).message;
          emit({ stage: 'review', providerId: p.id, status: 'fail', error });
          noteFailure('review', p.id, error);
          throw e;
        }
      }),
    );
    for (const s of stage2) if (s.status === 'fulfilled') reviews.push(s.value);
  }
  const { scores, winner, disagreement } = aggregate(answers, reviews);

  // Stage 3: the chosen chairman first, then seats that answered (best-ranked first), skipping benched ones.
  const rankedSeatIds = scores.map((s) => s.providerId);
  const backups = opts.seats
    .filter((p) => p.id !== opts.chairman.id && rankedSeatIds.includes(p.id))
    .sort((a, b) => rankedSeatIds.indexOf(a.id) - rankedSeatIds.indexOf(b.id));
  const chairs = [opts.chairman, ...backups].filter((p) => !benched.has(p.id));
  const chair = await runChair({ question: opts.question, context: opts.context, answers, reviews, scores, disagreement, chairs, timeoutMs, signal: opts.signal, onEvent: emit });
  failures.push(...chair.failures);

  return {
    question: opts.question,
    context: opts.context,
    startedAt,
    finishedAt: new Date().toISOString(),
    answers,
    reviews,
    scores,
    winner,
    disagreement,
    final: chair.final,
    failures,
  };
}

/** A readable Markdown report of a council run. */
export function councilReport(r: CouncilResult): string {
  const lines: string[] = [];
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  lines.push('# Council report', '');
  lines.push(`Started ${r.startedAt} · finished ${r.finishedAt}`, '');
  lines.push('## Question', '', r.question, '');
  lines.push('## Final answer', '');
  if (r.final) {
    lines.push(`_Written by ${r.final.providerId}${r.final.fallback ? ' (fallback: best-ranked answer, no chairman synthesis)' : ' as chairman'}._`, '', r.final.text, '');
  } else lines.push('No final answer.', '');
  lines.push('## Peer ranking', '');
  lines.push('| Rank | Response | Seat | Model | Borda | 1st votes | Answer time |', '| --- | --- | --- | --- | --- | --- | --- |');
  r.scores.forEach((s, i) => {
    const a = r.answers.find((x) => x.label === s.label);
    lines.push(`| ${i + 1} | ${s.label} | ${s.providerId} | ${a?.model ?? ''} | ${s.borda} | ${s.firstPlaceVotes} | ${a ? secs(a.ms) : ''} |`);
  });
  lines.push('');
  lines.push(`Disagreement: ${r.disagreement === null ? 'not measured (fewer than two answers or no valid reviews)' : `${Math.round(r.disagreement * 100)}%`}`, '');
  if (r.failures.length) {
    lines.push('## Problems', '');
    for (const f of r.failures) lines.push(`- ${f.stage} · ${f.providerId}: ${f.error}`);
    lines.push('');
  }
  lines.push('## Reviews', '');
  for (const rv of r.reviews) {
    lines.push(`### ${rv.reviewerId} ${rv.ok ? `ranked ${rv.ranking.join(' > ')}` : '(invalid ranking)'}`, '');
    for (const [l, n] of Object.entries(rv.notes)) lines.push(`- **${l}:** ${n}`);
    if (rv.risks.length) {
      lines.push('', 'Risks:');
      for (const risk of rv.risks) lines.push(`- ${risk}`);
    }
    lines.push('');
  }
  lines.push('## Individual answers', '');
  for (const a of r.answers) {
    lines.push(`### Response ${a.label} · ${a.providerId} (${a.model}) · ${secs(a.ms)}`, '', a.text, '');
  }
  return lines.join('\n');
}
