import assert from 'node:assert/strict';
import { test } from 'node:test';
import { understand } from '../src/poster.ts';

const cases: [string, string | null][] = [
  ['Call it Winter Market', 'title=Winter Market'],
  ['call it “Winter Market”.', 'title=Winter Market'],
  ['No, call it Night Market', 'title=Night Market'],
  ['make the title Summer Fair', 'title=Summer Fair'],
  ['change the title to Food and Wine', 'title=Food and Wine'],
  ['rename it to Green Day', 'title=Green Day'],
  ['Make it green', 'color=green'],
  ['make it red and change the date to Friday 3 April', 'color=red date=Friday 3 April'],
  ['the date is 12 may', 'date=12 may'],
  ['move it to sunday', 'date=Sunday'],
  ['entry costs $5', 'price=$5'],
  ['make it 10 euros, then make the title bigger', 'price=10 euros size=bigger'],
  ['it is free', 'price=Free entry'],
  ['please make it bigger', 'size=bigger'],
  ['open my email', null],
  ['', null],
];
for (const [said, want] of cases) {
  test(`“${said}”`, () => {
    const got = understand(said)?.map((a) => `${a.field}=${a.value}`).join(' ') ?? null;
    assert.equal(got, want);
  });
}
