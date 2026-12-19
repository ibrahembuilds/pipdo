/**
 * Pull the first JSON object out of a model reply.
 * Models often wrap JSON in ```json fences or add a sentence before it.
 */
export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const tries = [fenced?.[1], text].filter((t): t is string => typeof t === 'string');
  for (const t of tries) {
    const start = t.indexOf('{');
    if (start < 0) continue;
    // Walk forward to the matching closing brace, respecting strings.
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < t.length; i++) {
      const ch = t[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            const v: unknown = JSON.parse(t.slice(start, i + 1));
            if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
          } catch {
            // try the next candidate
          }
          break;
        }
      }
    }
  }
  return undefined;
}

/** Parse JSON Lines, skipping lines that are not JSON (CLIs sometimes print banners). */
export function parseJsonLines(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const v: unknown = JSON.parse(s);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>);
    } catch {
      // ignore partial or non-JSON lines
    }
  }
  return out;
}

export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}
