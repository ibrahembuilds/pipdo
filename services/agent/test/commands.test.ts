import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe as say, LineSplitter, parseKeys, parseLine } from '../src/commands.ts';
import { instantCommands } from '../src/instant.ts';
import { checkCommand, RISKY_NAME } from '../src/safety.ts';

test('parses every command form, ignores prose', () => {
  assert.deepEqual(parseLine('click 640 300'), { verb: 'click', target: { kind: 'xy', x: 640, y: 300 } });
  assert.deepEqual(parseLine('- click (640, 300)'), { verb: 'click', target: { kind: 'xy', x: 640, y: 300 } });
  assert.deepEqual(parseLine('click #12'), { verb: 'click', target: { kind: 'el', i: 12 } });
  assert.deepEqual(parseLine('click 10 20 right'), { verb: 'right', target: { kind: 'xy', x: 10, y: 20 } });
  assert.deepEqual(parseLine('double #3'), { verb: 'double', target: { kind: 'el', i: 3 } });
  assert.deepEqual(parseLine('drag 1 2 30 40'), { verb: 'drag', from: { kind: 'xy', x: 1, y: 2 }, to: { kind: 'xy', x: 30, y: 40 } });
  assert.deepEqual(parseLine('scroll 500 400 down 5'), { verb: 'scroll', target: { kind: 'xy', x: 500, y: 400 }, dir: 'down', amount: 5 });
  assert.deepEqual(parseLine('scroll up'), { verb: 'scroll', target: null, dir: 'up', amount: 3 });
  assert.deepEqual(parseLine('type "hello\\nworld \\"x\\""'), { verb: 'type', text: 'hello\nworld "x"', target: null });
  assert.deepEqual(parseLine('type #4 "abc"'), { verb: 'type', text: 'abc', target: { kind: 'el', i: 4 } });
  assert.deepEqual(parseLine('key ctrl+shift+t'), { verb: 'key', keys: ['ctrl', 'shift', 't'] });
  assert.deepEqual(parseLine('press Control + Return'), { verb: 'key', keys: ['ctrl', 'enter'] });
  assert.deepEqual(parseLine('open "Notepad"'), { verb: 'open', target: 'Notepad' });
  assert.deepEqual(parseLine('wait 9000'), { verb: 'wait', ms: 5000 });
  assert.deepEqual(parseLine('done "Saved the file"'), { verb: 'done', text: 'Saved the file' });
  assert.equal(parseLine('The dialog is still showing, so I will click Save.'), null);
  assert.equal(parseLine(''), null);
  assert.equal(parseLine('key ctrl+banana'), null);
  assert.equal(parseLine('click here'), null);
});

test('keys and plain descriptions', () => {
  assert.deepEqual(parseKeys('ctrl s'), ['ctrl', 's']);
  assert.deepEqual(parseKeys('+'), ['plus']);
  assert.equal(say(parseLine('key ctrl+s')!), 'Press Ctrl+S');
  assert.equal(say(parseLine('click #2')!, 'Save'), 'Click “Save”');
  assert.equal(say(parseLine('open "Paint"')!), 'Open Paint');
});

test('streamed text is split into complete lines', () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push('click 1 '), []);
  assert.deepEqual(s.push('2\ntype "a'), ['click 1 2']);
  assert.deepEqual(s.push('b"\r\n'), ['type "ab"']);
  assert.deepEqual(s.push('done "x"'), []);
  assert.deepEqual(s.end(), ['done "x"']);
});

test('instant requests need no AI', () => {
  assert.deepEqual(instantCommands('scroll down'), [{ verb: 'scroll', target: null, dir: 'down', amount: 5 }]);
  assert.deepEqual(instantCommands('New tab'), [{ verb: 'key', keys: ['ctrl', 't'] }]);
  assert.deepEqual(instantCommands('press ctrl+s'), [{ verb: 'key', keys: ['ctrl', 's'] }]);
  assert.deepEqual(instantCommands('Open note pad.'), [{ verb: 'open', target: 'notepad' }]);
  assert.deepEqual(instantCommands('Please open calculator.'), [{ verb: 'open', target: 'calc' }]);
  assert.deepEqual(instantCommands('open Notepad'), [{ verb: 'open', target: 'Notepad' }]);
  assert.deepEqual(instantCommands('go to example.com'), [{ verb: 'open', target: 'https://example.com' }]);
  assert.deepEqual(instantCommands('type Hello There'), [{ verb: 'type', text: 'Hello There', target: null }]);
  assert.deepEqual(instantCommands('type "hello in notepad"'), [{ verb: 'type', text: 'hello in notepad', target: null }]);
  assert.equal(instantCommands('type hello in notepad'), null);
  assert.equal(instantCommands('open notepad and write a poem'), null);
  assert.equal(instantCommands('write an email to my boss about Friday'), null);
  assert.equal(instantCommands('find the cheapest flight to Penang'), null);
});

test('searches open the results page at once; anything more goes to the AI', () => {
  const yt = 'https://www.youtube.com/results?search_query=';
  assert.deepEqual(instantCommands('Search YouTube for pivot tables in Excel'), [{ verb: 'open', target: `${yt}pivot+tables+in+Excel` }]);
  assert.deepEqual(instantCommands('search on youtube for lo-fi music.'), [{ verb: 'open', target: `${yt}lo-fi+music` }]);
  assert.deepEqual(instantCommands('Find pivot tables on YouTube'), [{ verb: 'open', target: `${yt}pivot+tables` }]);
  assert.deepEqual(instantCommands('please youtube "how to trim a video"'), [{ verb: 'open', target: `${yt}how+to+trim+a+video` }]);
  assert.deepEqual(instantCommands('google cheap flights to Lisbon?'), [{ verb: 'open', target: 'https://www.google.com/search?q=cheap+flights+to+Lisbon' }]);
  assert.deepEqual(instantCommands('search the web for C# & .NET'), [{ verb: 'open', target: 'https://www.google.com/search?q=C%23+%26+.NET' }]);
  assert.deepEqual(instantCommands('look up rust tutorials on bing'), [{ verb: 'open', target: 'https://www.bing.com/search?q=rust+tutorials' }]);
  assert.equal(instantCommands('search youtube for pivot tables and play the first one'), null);
  assert.equal(instantCommands('find a video on pivot tables and watch it'), null);
  assert.equal(instantCommands('search my email for the invoice'), null);
  assert.deepEqual(instantCommands('open youtube'), [{ verb: 'open', target: 'youtube' }], 'open is unchanged');
});

test('safety gate: confirm risky clicks and shortcuts, deny secrets and shell wipes', () => {
  const click = parseLine('click 1 1')!;
  assert.equal(checkCommand(click, { target: { name: 'Send', role: 'button' } }).kind, 'confirm');
  assert.equal(checkCommand(click, { target: { name: '', context: 'Delete conversation' } }).kind, 'confirm');
  assert.equal(checkCommand(click, { target: { name: 'Save', role: 'button' } }).kind, 'allow');
  assert.equal(checkCommand(click, { target: { name: 'Sender details', role: 'text' } }).kind, 'allow');
  assert.ok(RISKY_NAME.test("Don't save"));

  const typeHi = parseLine('type "hi"')!;
  assert.equal(checkCommand(typeHi, { focused: { name: 'Password', password: true } }).kind, 'deny');
  assert.equal(checkCommand(typeHi, { focused: { name: 'Verification code' } }).kind, 'confirm');
  assert.equal(checkCommand(parseLine('type "4111 1111 1111 1111"')!, {}).kind, 'deny');
  assert.equal(checkCommand(parseLine('type "rm -rf /"')!, {}).kind, 'deny');
  assert.equal(checkCommand(parseLine('type "Remove-Item C:\\\\x -Recurse"')!, {}).kind, 'deny');
  assert.equal(checkCommand(parseLine('type "Please format the report"')!, {}).kind, 'allow');
  const term = { hwnd: 1, title: 'x', pid: 1, process: 'WindowsTerminal', exe: '', x: 0, y: 0, w: 1, h: 1, minimized: false };
  assert.equal(checkCommand(parseLine('type "dir\\n"')!, { window: term }).kind, 'confirm');
  assert.equal(checkCommand(parseLine('key enter')!, { window: term }).kind, 'confirm');

  assert.equal(checkCommand(parseLine('key ctrl+enter')!, {}).kind, 'confirm');
  assert.equal(checkCommand(parseLine('key shift+delete')!, {}).kind, 'confirm');
  assert.equal(checkCommand(parseLine('key ctrl+s')!, {}).kind, 'allow');
  assert.equal(checkCommand(parseLine('key enter')!, { focused: { name: 'Send', role: 'button' } }).kind, 'confirm');

  assert.equal(checkCommand(parseLine('open "file:///C:/x"')!, {}).kind, 'deny');
  assert.equal(checkCommand(parseLine('open "javascript:alert(1)"')!, {}).kind, 'deny');
  assert.equal(checkCommand(parseLine('open "https://example.com"')!, {}).kind, 'allow');
  assert.equal(checkCommand(parseLine('open "Notepad"')!, {}).kind, 'allow');
});
