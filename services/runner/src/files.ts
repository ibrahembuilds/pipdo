import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { StepError } from './errors.ts';

/** Resolve the real location (following links) of a path that may not exist yet. */
function realTarget(path: string): string {
  let dir = resolve(path);
  const tail: string[] = [];
  while (!existsSync(dir)) {
    tail.unshift(dir.slice(dirname(dir).length + 1));
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return resolve(realpathSync(dir), ...tail);
}

/** Refuse any write outside the workflow's approved folders, checking the real resolved destination. */
export function assertInside(path: string, roots: string[]): string {
  const target = realTarget(path);
  for (const root of roots) {
    mkdirSync(root, { recursive: true });
    const r = realpathSync(root);
    const rel = relative(r, target);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return target;
  }
  throw new StepError('folder_not_allowed', `Writing to ${target} is outside this workflow's approved folders.`, { needsYou: true });
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Write via a temp file + rename, so a crash never leaves a half-written deliverable. */
export function writeFileAtomic(path: string, content: string, roots: string[]): { path: string; sha256: string } {
  const target = assertInside(path, roots);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, target);
  return { path: target, sha256: sha256Text(readFileSync(target, 'utf8')) };
}
