import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { LIST_MAX, parseDelimited, readTaskList, tasksFromRows, tasksFromText } from '../src/tasklist.ts';

/** A minimal zip (deflated entries), like Word and Excel write. */
function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = deflateRawSync(raw);
    const n = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, dir, end]));
}

const bytes = (s: string) => new TextEncoder().encode(s);

test('text: one task per line', () => {
  assert.deepEqual(tasksFromText('open notepad\n\nscroll down\r\ngo to github.com\n').tasks, ['open notepad', 'scroll down', 'go to github.com']);
});

test('text: with list items, titles and intros are left out; markers are removed', () => {
  const md = '# Monday\nPlease do these:\n1. Open Notepad\n2) Write “hello”\n- Save it as hello.txt\n* [ ] Close Notepad\n- [x] Already done\nStep 6: Open Paint\n';
  assert.deepEqual(tasksFromText(md).tasks, ['Open Notepad', 'Write “hello”', 'Save it as hello.txt', 'Close Notepad', 'Open Paint']);
});

test('text: indented lines belong to the task above', () => {
  const t = tasksFromText('- Open Excel\n    - open sales.xlsx\n    then sort by date\n- Email Sam\n').tasks;
  assert.deepEqual(t, ['Open Excel\n- open sales.xlsx then sort by date', 'Email Sam']);
});

test('text: a Markdown table uses its Task column and skips done rows', () => {
  const md = '| # | Task | File | Done |\n|---|---|---|---|\n| 1 | Open the report | report.xlsx | |\n| 2 | Print it | | yes |\n| 3 | Send to Ana | | no |\n';
  assert.deepEqual(tasksFromText(md).tasks, ['Open the report (File: report.xlsx)', 'Send to Ana']);
});

test('rows without a Task header: each row is a task', () => {
  assert.deepEqual(
    tasksFromRows([
      ['open notepad', ''],
      ['go to', 'github.com'],
      ['', ''],
    ]),
    ['open notepad', 'go to — github.com'],
  );
});

test('csv: quotes, commas and semicolons', async () => {
  assert.deepEqual(parseDelimited('a,"b, c","say ""hi"""\n1,2,3', ','), [
    ['a', 'b, c', 'say "hi"'],
    ['1', '2', '3'],
  ]);
  const l = await readTaskList('jobs.csv', bytes('To do;Where\nWrite the summary;Word\n"Rename files; then zip";Explorer\n'));
  assert.deepEqual(l.tasks, ['Write the summary (Where: Word)', 'Rename files; then zip (Where: Explorer)']);
});

test('only the first 50 are kept, and the rest are counted', () => {
  const l = tasksFromText(Array.from({ length: 53 }, (_, i) => `task ${i + 1}`).join('\n'));
  assert.equal(l.tasks.length, LIST_MAX);
  assert.equal(l.more, 3);
});

test('Word: numbered paragraphs are tasks; the title and intro are not', async () => {
  const p = (text: string, extra = '') => `<w:p>${extra}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const list = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>';
  const sub = '<w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr>';
  const doc = `<w:document><w:body>${p('Weekly jobs', '<w:pPr><w:pStyle w:val="Title"/></w:pPr>')}${p('Do these in order:')}${p('Open Notepad', list)}${p('type &quot;done&quot; &amp; save', sub)}${p('Open Paint', list)}</w:body></w:document>`;
  const l = await readTaskList('jobs.docx', zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': doc }));
  assert.deepEqual(l.tasks, ['Open Notepad\n- type "done" & save', 'Open Paint']);
});

test('Word: a table with a Task column', async () => {
  const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
  const row = (...c: string[]) => `<w:tr>${c.map(cell).join('')}</w:tr>`;
  const doc = `<w:document><w:body><w:tbl>${row('Task', 'Status')}${row('Check email', 'Done')}${row('Update the sheet', 'To do')}</w:tbl></w:body></w:document>`;
  assert.deepEqual((await readTaskList('t.docx', zip({ 'word/document.xml': doc }))).tasks, ['Update the sheet']);
});

test('Excel: the first sheet, shared and inline strings, Task column', async () => {
  const shared = '<sst><si><t>Task</t></si><si><t>Owner</t></si><si><r><t>Open </t></r><r><t>Notepad</t></r></si></sst>';
  const sheet =
    '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
    '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="inlineStr"><is><t>me</t></is></c></row>' +
    '<row r="3"><c r="B3" t="inlineStr"><is><t>no task here</t></is></c></row>' +
    '<row r="4"><c r="A4" t="inlineStr"><is><t>Scroll down</t></is></c></row>' +
    '</sheetData></worksheet>';
  const l = await readTaskList('book.xlsx', zip({ 'xl/sharedStrings.xml': shared, 'xl/worksheets/sheet2.xml': '<worksheet/>', 'xl/worksheets/sheet1.xml': sheet }));
  assert.deepEqual(l.tasks, ['Open Notepad (Owner: me)', 'Scroll down']);
});

test('files it cannot read say what to do', async () => {
  await assert.rejects(readTaskList('old.doc', bytes('x')), /Save it as \.docx/);
  await assert.rejects(readTaskList('list.pdf', bytes('%PDF')), /PDF lists cannot be read/);
  await assert.rejects(readTaskList('list.png', bytes('x')), /paperclip/);
  await assert.rejects(readTaskList('empty.txt', bytes('# Just a title\n')), /No tasks found/);
  await assert.rejects(readTaskList('bad.docx', bytes('not a zip')), /damaged/);
});

test('UTF-16 text from Excel “Unicode text”', async () => {
  const text = 'Task\tWhere\nOpen Notepad\there\n';
  const b = new Uint8Array(2 + text.length * 2);
  b[0] = 0xff;
  b[1] = 0xfe;
  for (let i = 0; i < text.length; i++) b[2 + i * 2] = text.charCodeAt(i);
  assert.deepEqual((await readTaskList('u.tsv', b)).tasks, ['Open Notepad (Where: here)']);
});
