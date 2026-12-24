import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAgent } from '../src/agent.ts';
import { parseLine } from '../src/commands.ts';
import { checkCommand } from '../src/safety.ts';
import { Desk, el, quick, ScriptBrain, win } from './fakes.ts';

const kind = (line: string, ctx: Parameters<typeof checkCommand>[1] = {}) => checkCommand(parseLine(line)!, ctx).kind;

test('typing into a listed field checks that field, not the one that had focus before', async () => {
  const h = new Desk(win(1, 'chrome', 'Sign in'));
  h.els.set(1, [el(1, 'edit', 'Email'), el(2, 'edit', 'Your secret', { password: true })]);
  h.focusedEl = { role: 'edit', name: 'Email' };
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain('type #2 "hunter2"', 'done "x"'), ...quick });
  assert.ok(!h.log.some((l) => l.startsWith('type ')), h.log.join('\n'));
});

test('a click that lands in a password field stops the typing that follows it', async () => {
  const h = new Desk(win(1, 'chrome', 'Sign in'));
  h.els.set(1, [el(1, 'edit', 'Field')]);
  h.after = (cmd) => {
    if (cmd === 'click') h.focusedEl = { role: 'edit', name: 'Field', password: true };
  };
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain('type #1 "hunter2"', 'done "x"'), ...quick });
  assert.ok(h.log.some((l) => l.startsWith('click ')));
  assert.ok(!h.log.some((l) => l.startsWith('type ')), h.log.join('\n'));
});

test('dragging onto the Recycle Bin asks first', async () => {
  const h = new Desk(win(1, 'explorer', 'Desktop'));
  h.under = (x) => (x > 500 ? { role: 'listitem', name: 'Recycle Bin' } : { role: 'listitem', name: 'Report.docx' });
  h.allow = false;
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain('drag 100 100 600 600', 'done "x"'), ...quick });
  assert.deepEqual(h.asked, ['Drag onto “Recycle Bin”?']);
  assert.ok(!h.log.some((l) => l.startsWith('drag ')));
});

test('background: a click on a spot is checked against the control there, and asks when nobody knows what is there', async () => {
  const h = new Desk(win(1, 'mail', 'New message'));
  h.els.set(1, [el(1, 'button', 'Send', { x: 100, y: 100, w: 60, h: 30 })]);
  h.answers = { postClick: { did: true, how: 'message' } };
  h.allow = false;
  await runAgent({ task: 'x', mode: 'background' }, { helper: h, brain: new ScriptBrain('click 120 110', 'click 900 700', 'done "x"'), ...quick });
  assert.equal(h.asked[0], 'Click “Send”?');
  assert.match(h.asked[1]!, /can’t tell what is there/);
  assert.ok(!h.log.some((l) => l.startsWith('postClick ')));
});

test('with the mouse: when Windows does not say what is under the pointer, the list is used, then it asks', async () => {
  const h = new Desk(win(1, 'mail', 'New message'));
  h.els.set(1, [el(1, 'button', 'Send', { x: 100, y: 100, w: 60, h: 30 })]);
  h.under = () => null;
  h.allow = false;
  await runAgent({ task: 'x', mode: 'drive' }, { helper: h, brain: new ScriptBrain('click 120 110', 'click 900 700', 'done "x"'), ...quick });
  assert.equal(h.asked.length, 2, h.asked.join('\n'));
  assert.ok(!h.log.some((l) => l.startsWith('click ')));
});

test('Enter sends in chat apps, so it asks; searching there does not', () => {
  const box = { role: 'edit', name: 'Type a message' };
  for (const [process, title] of [
    ['slack', 'general - Acme - Slack'],
    ['ms-teams', 'Chat | Ana | Microsoft Teams'],
    ['WhatsApp.Root', 'WhatsApp'],
    ['Discord', '#general | Discord'],
    ['chrome', '(3) WhatsApp - Google Chrome'],
    ['msedge', 'Messenger | Facebook and 2 more pages - Work - Microsoft​ Edge'],
  ] as const) {
    const window = win(1, process, title);
    assert.equal(kind('key enter', { window, focused: box }), 'confirm', process);
    assert.equal(kind('type "\\n"', { window, focused: box }), 'confirm', process);
    assert.equal(kind('key enter', { window, focused: { role: 'edit', name: 'Search' } }), 'allow', process);
    assert.equal(kind('key shift+enter', { window, focused: box }), 'allow', 'a new line');
    assert.equal(kind('type "hi\\nthere"', { window, focused: box }), 'allow', 'pasting never sends');
  }
  assert.equal(kind('key enter', { window: win(1, 'telegram', 'Telegram'), focused: { role: 'edit', name: 'Поиск' } }), 'allow');
  const chrome = win(1, 'chrome', 'Pivot tables - Google Search - Google Chrome');
  assert.equal(kind('key enter', { window: chrome, focused: { role: 'edit', name: 'Address and search bar' } }), 'allow');
  assert.equal(kind('key enter', { window: win(1, 'chrome', 'WhatsApp - Google Chrome'), focused: { role: 'edit', name: 'Address and search bar' } }), 'allow');
  assert.equal(kind('key enter', { window: win(1, 'Notepad', 'Slack notes.txt - Notepad'), focused: { role: 'document', name: 'Text editor' } }), 'allow');
});

test('the Run box is a terminal: Enter there asks', () => {
  const run = win(1, 'explorer', 'Run');
  assert.equal(kind('key enter', { window: run, focused: { role: 'edit', name: 'Open:' } }), 'confirm');
  assert.equal(kind('key enter', { window: win(1, 'explorer', 'Documents - File Explorer'), focused: { role: 'listitem', name: 'Report' } }), 'allow');
});

test('Space presses the focused button too, and Yes in a delete dialog is a delete', () => {
  assert.equal(kind('key space', { focused: { role: 'button', name: 'Delete' } }), 'confirm');
  assert.equal(kind('key space', { focused: { role: 'edit', name: 'Delete reason' } }), 'allow');
  const dialog = win(1, 'explorer', 'Delete File');
  assert.equal(kind('click 1 1', { window: dialog, target: { role: 'button', name: 'Yes' } }), 'confirm');
  assert.equal(kind('key enter', { window: dialog, focused: { role: 'button', name: 'Yes' } }), 'confirm');
  assert.equal(kind('click 1 1', { window: dialog, target: { role: 'button', name: 'No' } }), 'allow');
  assert.equal(kind('click 1 1', { window: win(1, 'Notepad', 'Notepad'), target: { role: 'button', name: 'Yes' } }), 'allow');
});

test('Send, Delete and Pay are known in other languages; ordinary words are not', () => {
  const risky = ['Enviar', 'Eliminar', 'Pagar ahora', 'Envoyer', 'Supprimer', 'Se déconnecter', 'Senden', 'Löschen', 'Jetzt kaufen', 'Nicht speichern', 'Excluir', 'Invia', 'Elimina', 'Verzenden', 'Verwijderen', 'Wyślij', 'Usuń', 'Gönder', 'Satın al', 'Kirim', 'Hapus', 'Hantar', 'Padam', 'Bayar sekarang', 'Отправить', 'Удалить', 'إرسال', 'حذف', 'Gửi', 'Xóa', '发送', '删除', '立即支付', '送信', '削除', '보내기', '삭제', 'ส่ง', 'ลบ'];
  for (const name of risky) assert.equal(kind('click 1 1', { target: { role: 'button', name } }), 'confirm', name);
  const fine = ['Guardar', 'Enregistrer', 'Speichern', 'Simpan', 'Abrir', 'Öffnen', 'Batal', 'Suivant', 'Сохранить', 'حفظ', '保存', '打开', '저장', 'บันทึก', 'Absender anzeigen', 'Bibliotheek', 'Silver'];
  for (const name of fine) assert.equal(kind('click 1 1', { target: { role: 'button', name } }), 'allow', name);
});
