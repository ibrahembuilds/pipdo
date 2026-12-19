import type { Command } from './commands.ts';
import type { PointInfo, WindowInfo } from './helper.ts';

/**
 * The safety gate. Every command passes through it just before it runs, with what is really
 * under the pointer or in focus at that moment (from Windows UI Automation, not from the model).
 *
 * deny:    never run (typing into password fields, destructive shell commands, odd addresses).
 * confirm: runs only if you press Allow on the bar at the top of the screen.
 */
export type Verdict = { kind: 'allow' } | { kind: 'confirm'; reason: string } | { kind: 'deny'; reason: string };

export interface GateContext {
  /** What is under the pointer target (clicks, drags). */
  target?: PointInfo | null;
  /** The element that has keyboard focus (typing, keys). */
  focused?: PointInfo | null;
  /** The window in front. */
  window?: WindowInfo | null;
}

const ALLOW: Verdict = { kind: 'allow' };

/** Buttons and links whose click has effects outside this computer, or deletes things. */
export const RISKY_NAME = new RegExp(
  String.raw`\b(send|send now|submit|post|publish|tweet|reply all|pay|pay now|purchase|buy|buy now|order|place order|checkout|check out|` +
    String.raw`transfer|donate|subscribe|delete|delete all|remove|discard|don'?t save|empty (recycle )?bin|uninstall|format|factory reset|` +
    String.raw`sign out|log ?out|deactivate|close account|share|merge|deploy|confirm purchase|confirm payment|approve|authori[sz]e)\b`,
  'i',
);

/** Fields that take secrets or money details. */
const SENSITIVE_FIELD = /\b(pass(word|code|phrase)?|pin|otp|one[- ]time|verification code|security code|2fa|mfa|cvv|cvc|card number|credit card|iban|routing|account number|ssn|social security|seed phrase|recovery phrase|private key|api key|secret)\b/i;

/** Commands that wipe disks, delete trees or run downloaded code, when typed into a shell. */
const DANGEROUS_TEXT = new RegExp(
  [
    String.raw`\brm\s+-[a-z]*[rf][a-z]*\b`,
    String.raw`\b(del|erase)\s+(\/[a-z]\s+)*.*(\/s|\/q)`,
    String.raw`\b(rd|rmdir)\s+\/s\b`,
    String.raw`\bformat(\.com)?\s+[a-z]:`,
    String.raw`\bremove-item\b.*-recurse`,
    String.raw`\b(diskpart|bcdedit|vssadmin\s+delete|cipher\s+\/w|clear-disk|format-volume|initialize-disk)\b`,
    String.raw`\bshutdown(\.exe)?\s+\/[srp]\b`,
    String.raw`\breg(\.exe)?\s+(delete|import|restore)\b`,
    String.raw`\b(iex|invoke-expression)\b`,
    String.raw`\b(powershell|pwsh)(\.exe)?\b.*\s-e(nc(odedcommand)?)?\s`,
    String.raw`\b(curl|wget|iwr|invoke-webrequest)\b.*\|\s*(sh|bash|iex|powershell|pwsh)\b`,
    String.raw`\bsudo\b`,
    String.raw`\bmkfs\b`,
  ].join('|'),
  'i',
);

/** A card number or similar long digit run is never typed by the agent. */
const CARD_NUMBER = /\b(?:\d[ -]?){13,19}\b/;

const TERMINALS = /^(cmd|powershell|pwsh|windowsterminal|wt|conhost|openconsole|bash|wsl|mintty|alacritty|wezterm-gui|ubuntu\d*)$/i;

function label(p: PointInfo | null | undefined): string {
  if (!p) return '';
  return (p.name || p.context || '').trim();
}

export function isTerminal(w: WindowInfo | null | undefined): boolean {
  return !!w && TERMINALS.test(w.process);
}

function has(keys: string[], ...want: string[]): boolean {
  return want.every((k) => keys.includes(k));
}

export function checkCommand(cmd: Command, ctx: GateContext = {}): Verdict {
  switch (cmd.verb) {
    case 'click':
    case 'double':
    case 'right': {
      const name = label(ctx.target);
      if (cmd.verb !== 'right' && name && RISKY_NAME.test(name)) return { kind: 'confirm', reason: `Click “${name.slice(0, 60)}”?` };
      return ALLOW;
    }
    case 'drag': {
      const name = label(ctx.target);
      if (/recycle bin|trash|delete/i.test(name)) return { kind: 'confirm', reason: `Drag onto “${name.slice(0, 60)}”?` };
      return ALLOW;
    }
    case 'type': {
      if (ctx.focused?.password) return { kind: 'deny', reason: 'I never type into password fields. Type it yourself, then ask me to continue.' };
      if (DANGEROUS_TEXT.test(cmd.text)) return { kind: 'deny', reason: 'That text is a command that can delete files or run downloaded code, so I will not type it.' };
      if (CARD_NUMBER.test(cmd.text.replace(/[^\d -]/g, ' '))) return { kind: 'deny', reason: 'That looks like a card or account number. Type it yourself.' };
      const field = label(ctx.focused);
      if (field && SENSITIVE_FIELD.test(field)) return { kind: 'confirm', reason: `Type into “${field.slice(0, 50)}”?` };
      if (/\n/.test(cmd.text) && isTerminal(ctx.window)) return { kind: 'confirm', reason: 'Run this in the terminal?' };
      return ALLOW;
    }
    case 'key': {
      const k = cmd.keys;
      if (has(k, 'shift', 'delete')) return { kind: 'confirm', reason: 'Shift+Delete deletes permanently. Go ahead?' };
      if (has(k, 'ctrl', 'enter') || has(k, 'alt', 's')) return { kind: 'confirm', reason: 'This shortcut usually sends a message. Send it?' };
      if (k.length === 1 && k[0] === 'enter') {
        if (isTerminal(ctx.window)) return { kind: 'confirm', reason: 'Run the command in the terminal?' };
        const name = label(ctx.focused);
        if (name && RISKY_NAME.test(name) && /button|hyperlink|link|menuitem|splitbutton/.test(ctx.focused?.role ?? '')) {
          return { kind: 'confirm', reason: `Press “${name.slice(0, 60)}”?` };
        }
      }
      if (k.length === 1 && k[0] === 'delete' && /explorer/i.test(ctx.window?.process ?? '')) {
        return { kind: 'confirm', reason: 'Delete the selected files?' };
      }
      return ALLOW;
    }
    case 'open': {
      const t = cmd.target.trim();
      if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^(https?:\/\/|mailto:)/i.test(t)) return { kind: 'deny', reason: 'I only open web addresses (https://…) and apps.' };
      if (!/^(https?:\/\/|mailto:)/i.test(t) && !/^[\w .&+()'-]{1,80}$/.test(t)) return { kind: 'deny', reason: 'That is not an app name or a web address.' };
      return ALLOW;
    }
    default:
      return ALLOW;
  }
}
