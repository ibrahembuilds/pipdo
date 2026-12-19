/** Newest first. Predictions stay on the PC and only fill the editable task box. */
interface PastTask {
  task: string;
  mode: string;
  state: string;
  examples?: string[];
  list?: unknown;
  startedAt: string;
}

const key = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');
const usable = (t: PastTask | undefined): t is PastTask =>
  !!t && t.state === 'done' && t.mode === 'drive' && !t.list && !t.examples?.length &&
  t.task.length <= 160 && !/\b(password|otp|pin|api key|passcode|pay|send|submit|delete|purchase|transfer)\b|\d{6}/i.test(t.task);

export function predictTask(recent: PastTask[], pins: string[], input: string, now = Date.now()) {
  const typed = key(input);
  if (typed) {
    if (typed.length < 3) return null;
    const choices = [...pins, ...recent.filter(usable).map(t => t.task)];
    const match = choices.find(t => key(t).startsWith(typed) && key(t) !== typed);
    return match ? { text: match, reason: 'Complete task' } : null;
  }
  const last = recent[0];
  if (!usable(last) || now - Date.parse(last.startedAt) > 30 * 60_000) return null;
  const counts = new Map<string, { text: string; count: number }>();
  let total = 0;
  for (let i = 2; i < recent.length; i++) {
    const first = recent[i], next = recent[i - 1];
    if (!usable(first) || !usable(next) || key(first.task) !== key(last.task)) continue;
    const gap = Date.parse(next.startedAt) - Date.parse(first.startedAt);
    if (!(gap > 0 && gap <= 15 * 60_000) || key(first.task) === key(next.task)) continue;
    const item = counts.get(key(next.task)) ?? { text: next.task, count: 0 };
    item.count++;
    counts.set(key(next.task), item);
    total++;
  }
  const best = [...counts.values()].find(item => item.count >= 2 && item.count > total / 2);
  return best ? { text: best.text, reason: 'Usually next' } : null;
}
