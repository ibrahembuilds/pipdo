/** What a sentence asks for on the pretend poster of pipdo.site. A few rules, no AI. */
export type Field = 'title' | 'date' | 'price' | 'color' | 'size';
export interface Act {
  field: Field;
  value: string;
}

const COLORS = ['blue', 'green', 'red', 'orange', 'yellow', 'pink', 'purple', 'black'];

const MONTH = '(?:january|february|march|april|may|june|july|august|september|october|november|december)';
const DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day';
const NUM = '\\d{1,2}(?:st|nd|rd|th)?';
const DATE = new RegExp(`(${DAY}(?:[ ,]+(?:the +)?${NUM})?(?:[ ,]+(?:of +)?${MONTH})?|${NUM} +(?:of +)?${MONTH}|${MONTH} +${NUM}|tomorrow|today)`, 'i');
const TITLE = /(?:call(?: it| the poster)?|name it|rename(?: it)?(?: to)?|(?:title|headline|heading|name)\b.*?\b(?:to|is|say|says|be|as)|(?:title|headline|heading)|(?:it )?(?:should )?says?|write|type)\s+(.+)$/i;

const tidy = (s: string) => s.trim().replace(/^["“”']+|["“”'.!]+$/g, '').trim();
export const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the words ask for. Null: nothing this poster can do. */
export function understand(text: string): Act[] | null {
  const acts: Act[] = [];
  for (const raw of text.split(/\s*(?:[,;]\s*(?:and\s+)?|\band then\b|\bthen\b|\band\b)\s+/i)) {
    const p = raw.replace(/^(?:(?:no|wait|actually|ok|okay|please|also|now)\b[,. ]*)+/i, '').trim();
    if (!p) continue;
    const title = TITLE.exec(p);
    const price = /[€$£]\s?\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s?(?:euros?|dollars?|pounds?|€|\$|£)/i.exec(p);
    const color = COLORS.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(p));
    const about = /\b(title|headline|heading|name|call)\b/i.test(p);
    if (/\b(bigger|larger|smaller)\W*$/i.test(p)) acts.push({ field: 'size', value: /smaller/i.test(p) ? 'smaller' : 'bigger' });
    else if (!about && price) acts.push({ field: 'price', value: price[0] });
    else if (!about && /\bfree\b/i.test(p)) acts.push({ field: 'price', value: 'Free entry' });
    else if (!about && DATE.test(p)) acts.push({ field: 'date', value: upper(DATE.exec(p)?.[0] ?? '') });
    else if (color && !title) acts.push({ field: 'color', value: color });
    else if (title?.[1] && tidy(title[1])) acts.push({ field: 'title', value: tidy(title[1]).slice(0, 40) });
    else {
      // "Call it Food and Wine": the rest belongs to the title.
      const last = acts.at(-1);
      if (last?.field === 'title') last.value = `${last.value} and ${tidy(p)}`.slice(0, 40);
      else return null;
    }
  }
  return acts.length ? acts : null;
}
