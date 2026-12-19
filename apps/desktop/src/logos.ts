import type { LogoKey } from './api.ts';
import claude from './logos/claude-color.svg';
import codex from './logos/codex-color.svg';
import deepseek from './logos/deepseek-color.svg';
import gemini from './logos/gemini-color.svg';
import gemma from './logos/gemma-color.svg';
import lmstudio from './logos/lmstudio.svg';
import ollama from './logos/ollama.svg';
import openai from './logos/openai.svg';
import opencode from './logos/opencode.svg';
import openrouter from './logos/openrouter.svg';

/** Service logos from @lobehub/icons-static-svg (MIT). Each is a plain file: the app's CSP allows images from itself only. */
const LOGOS: Record<Exclude<LogoKey, 'generic'>, string> = { claude, codex, deepseek, gemini, gemma, lmstudio, ollama, openai, opencode, openrouter };

export function logoUrl(key: LogoKey): string | null {
  return key === 'generic' ? null : LOGOS[key];
}
