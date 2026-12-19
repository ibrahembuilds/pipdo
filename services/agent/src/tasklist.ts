/**
 * Read a list of tasks from a file you upload: one task per line or list item, a table column,
 * a Word list or an Excel column. Runs in the app (browser) and in tests (Node); no Node imports.
 */

export const LIST_MAX = 50;
export const LIST_TASK_MAX = 2000;
const FILE_MAX = 5 * 1024 * 1024;
const UNZIP_MAX = 20 * 1024 * 1024;

export interface TaskList {
  tasks: string[];
  /** Tasks past the first 50, left out. */
  more: number;
}

/** A list marker at the start of a line: bullets, 1. 1) (1) a) and "Step 3:". */
const MARK = /^(?:[-*+•·▪◦‣–—]\s+|\(?\d{1,3}[.)]\s+|[a-z][.)]\s+|(?:step|task|item)\s*#?\d{1,3}\s*[:.)\-–]\s*)/i;
const BOX = /^\[([ xX✓✔])\]\s*/;
const TASK_HEAD = /^(tasks?|to[\s-]?dos?|what(?: to do)?|actions?|steps?|descriptions?|jobs?|instructions?|work|items?)$/i;
const DONE_HEAD = /^(done|status|completed?|finished)$/i;
const DONE_VAL = /^(done|yes|y|x|✓|✔|true|completed?|finished)$/i;
const NUMBER_HEAD = /^(#|no\.?|n°|number|id|s\/?n)$/i;

const cap = (all: string[]): TaskList => ({
  tasks: all
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, LIST_MAX)
    .map((t) => t.slice(0, LIST_TASK_MAX)),
  more: Math.max(0, all.filter((t) => t.trim()).length - LIST_MAX),
});

/** Rows of a table to tasks. A header named Task (or To do, Action…) picks the column; a Done column skips finished rows. */
export function tasksFromRows(rows: string[][]): string[] {
  const full = rows.map((r) => r.map((c) => (c ?? '').trim())).filter((r) => r.some(Boolean));
  const head = full[0];
  if (!head) return [];
  const col = head.findIndex((h) => TASK_HEAD.test(h));
  if (col < 0) return full.map((r) => r.filter(Boolean).join(' — '));
  const done = head.findIndex((h) => DONE_HEAD.test(h));
  return full.slice(1).flatMap((r) => {
    const t = r[col] ?? '';
    if (!t || (done >= 0 && DONE_VAL.test(r[done] ?? ''))) return [];
    const extra = head.flatMap((h, i) => (i === col || i === done || !h || NUMBER_HEAD.test(h) || !r[i] ? [] : [`${h}: ${r[i]}`]));
    return [extra.length ? `${t} (${extra.join('; ')})` : t];
  });
}

interface Item {
  text: string;
  marked: boolean;
  indent: number;
  done: boolean;
}

/**
 * Plain text or Markdown. When at least two lines are list items, only list items count, so a title
 * or "Please do these:" is left out. Indented lines under an item belong to it. Ticked boxes are skipped.
 */
export function tasksFromText(text: string): TaskList {
  const items: Item[] = [];
  let table: string[][] | null = null;
  let last: Item | null = null;
  const flush = () => {
    if (!table) return;
    for (const t of tasksFromRows(table)) items.push({ text: t, marked: true, indent: 0, done: false });
    table = null;
    last = null;
  };
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n|\r/)) {
    const line = raw.replace(/\t/g, '    ').replace(/\s+$/, '');
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\|.*\|$/.test(trimmed)) {
      if (!/^\|[\s:|-]+\|$/.test(trimmed)) (table ??= []).push(trimmed.slice(1, -1).split('|'));
      continue;
    }
    flush();
    if (/^#{1,6}\s/.test(trimmed) || /^([-*_=])\1{2,}$/.test(trimmed.replace(/\s/g, '')) || trimmed.startsWith('```')) {
      last = null;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const m = MARK.exec(trimmed);
    let body = m ? trimmed.slice(m[0].length) : trimmed;
    const box = BOX.exec(body);
    if (box) body = body.slice(box[0].length);
    if (!body.trim()) continue;
    const prev = last as Item | null;
    if (prev && indent > prev.indent) {
      prev.text += m || box ? `\n- ${body}` : ` ${body.trim()}`;
      continue;
    }
    last = { text: body.trim(), marked: !!(m || box), indent, done: !!box && box[1] !== ' ' };
    items.push(last);
  }
  flush();
  const marked = items.filter((i) => i.marked);
  const use = marked.length >= 2 ? marked : items;
  return cap(use.filter((i) => !i.done).map((i) => i.text));
}

/** CSV with quotes. */
export function parseDelimited(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
      continue;
    }
    if (ch === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const csvSeparator = (text: string) => {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const count = (c: string) => first.split(c).length;
  return count(';') > count(',') ? ';' : count('\t') > count(',') ? '\t' : ',';
};

// ---- Word and Excel (zip files of XML) ----

export function unescapeXml(s: string): string {
  return s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    const n = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
  });
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const reader = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > UNZIP_MAX) {
      await reader.cancel();
      throw new Error('The file is too large inside.');
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The text files in a zip whose names pass `want`. */
export async function unzipText(buf: Uint8Array, want: (name: string) => boolean): Promise<Map<string, string>> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('This file is damaged or not a Word or Excel file.');
  const count = dv.getUint16(end + 10, true);
  let p = dv.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const out = new Map<string, string>();
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('This file is damaged.');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    if (!want(name)) continue;
    if (usize > UNZIP_MAX) throw new Error('The file is too large inside.');
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, dec.decode(data));
    else if (method === 8) out.set(name, dec.decode(await inflate(data)));
    else throw new Error('This file uses a kind of compression the app cannot read.');
  }
  return out;
}

const runs = (xml: string) =>
  [...xml.replace(/<w:(?:tab|br|cr)\/>/g, '<w:t> </w:t>').matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
    .map((m) => unescapeXml(m[1] ?? ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

/** Word's document.xml as Markdown-like text: numbered and bulleted paragraphs become list items, tables become | rows |. */
export function docxText(xml: string): string {
  const out: string[] = [];
  for (const m of xml.matchAll(/<w:tbl[\s>][\s\S]*?<\/w:tbl>|<w:p[\s>][\s\S]*?<\/w:p>/g)) {
    const part = m[0];
    if (part.startsWith('<w:tbl')) {
      for (const tr of part.matchAll(/<w:tr[\s>][\s\S]*?<\/w:tr>/g)) {
        const cells = [...tr[0].matchAll(/<w:tc[\s>][\s\S]*?<\/w:tc>/g)].map((tc) => runs(tc[0]).replace(/\|/g, '/'));
        out.push(`| ${cells.join(' | ')} |`);
      }
      out.push('');
      continue;
    }
    const text = runs(part);
    if (!text) continue;
    const style = /<w:pStyle w:val="([^"]+)"/.exec(part)?.[1] ?? '';
    if (/^(Title|Heading\d*|Subtitle)$/i.test(style)) out.push(`# ${text}`);
    else if (/<w:numPr>/.test(part) || /^List/i.test(style)) out.push(`${'  '.repeat(Number(/<w:ilvl w:val="(\d+)"/.exec(part)?.[1] ?? 0))}- ${text}`);
    else out.push(text);
  }
  return out.join('\n');
}

const colIndex = (ref: string) => {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
};

/** One Excel sheet as rows of cell text. */
export function xlsxRows(sheet: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  for (const r of sheet.matchAll(/<row[\s>][\s\S]*?<\/row>/g)) {
    const row: string[] = [];
    let next = 0;
    for (const c of r[0].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] ?? '';
      const inner = c[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const at = ref ? colIndex(ref) : next;
      next = at + 1;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const v = unescapeXml(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '');
      const value =
        type === 's'
          ? (shared[Number(v)] ?? '')
          : type === 'inlineStr'
            ? [...inner.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => unescapeXml(t[1] ?? '')).join('')
            : type === 'b'
              ? v === '1'
                ? 'TRUE'
                : 'FALSE'
              : v;
      while (row.length < at) row.push('');
      row[at] = value;
    }
    rows.push(row);
  }
  return rows;
}

export function sharedStrings(xml: string): string[] {
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((si) => [...(si[1] ?? '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => unescapeXml(t[1] ?? '')).join(''));
}

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder().decode(bytes);
}

/** Read the tasks in an uploaded file. Throws an Error with a message for people when it cannot. */
export async function readTaskList(name: string, bytes: Uint8Array): Promise<TaskList> {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (bytes.length > FILE_MAX) throw new Error(`${name} is larger than 5 MB. Upload a shorter list.`);
  let list: TaskList;
  if (ext === 'docx') {
    const files = await unzipText(bytes, (n) => n === 'word/document.xml');
    const doc = files.get('word/document.xml');
    if (!doc) throw new Error(`${name} does not look like a Word document.`);
    list = tasksFromText(docxText(doc));
  } else if (ext === 'xlsx') {
    const files = await unzipText(bytes, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    const sheets = [...files.keys()].filter((n) => n.startsWith('xl/worksheets/')).sort((a, b) => Number(/\d+/.exec(a.slice(14))?.[0]) - Number(/\d+/.exec(b.slice(14))?.[0]));
    const first = sheets[0] ? files.get(sheets[0]) : undefined;
    if (!first) throw new Error(`${name} does not look like an Excel workbook.`);
    list = cap(tasksFromRows(xlsxRows(first, sharedStrings(files.get('xl/sharedStrings.xml') ?? ''))));
  } else if (ext === 'doc' || ext === 'xls') {
    throw new Error(`${name} is an old Office file. Save it as .${ext}x (or as .txt) and upload that.`);
  } else if (ext === 'pdf') {
    throw new Error('PDF lists cannot be read yet. Copy the list into a .txt file, or save it from Word as .docx.');
  } else if (/^(png|jpe?g|gif|webp|bmp)$/.test(ext)) {
    throw new Error('For a picture of a list, attach it with the paperclip and write “do every task in this picture”.');
  } else {
    const text = decodeText(bytes);
    if (/\0/.test(text.slice(0, 2000))) throw new Error(`${name} is not a text file. Upload .txt, .md, .csv, Word (.docx) or Excel (.xlsx).`);
    list = ext === 'csv' || ext === 'tsv' ? cap(tasksFromRows(parseDelimited(text, ext === 'tsv' ? '\t' : csvSeparator(text)))) : tasksFromText(text);
  }
  if (!list.tasks.length) throw new Error(`No tasks found in ${name}. Put one task on each line, or in a column named Task.`);
  return list;
}
