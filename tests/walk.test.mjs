// Tests for tools/walk.html: reading the sheet's rows and working out progress. Offline, with made-up walkers.
//   node --test tests/walk.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../tools/walk.html', import.meta.url), 'utf8');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
const HEAD = 'Date,Steps,Gym,Note,Link,Daily goal\n';

// Opens the page. `sheet` is { name: csv }, or null when Google can't be reached.
async function open(sheet, hash = '') {
  const els = {}, el = id => els[id] ||= { innerHTML: '', textContent: '', addEventListener() {}, getBoundingClientRect: () => ({ top: 0 }) };
  const names = Object.keys(sheet || {});
  const page = vm.createContext({
    document: { getElementById: el }, location: { hostname: 'example.com', search: '', hash }, addEventListener() {}, setInterval() {}, URL, URLSearchParams,
    fetch: async url => {
      if (!sheet) throw new Error('offline');
      const gid = url.match(/gid=(\d+)/)?.[1];
      return { ok: true, text: async () => gid ? sheet[names[gid]] : names.map((n, i) => `items.push({name: ${JSON.stringify(n)}, pageUrl: "x", gid: "${i}",initialSheet: false});`).join('') };
    },
  });
  vm.runInContext(script + ';globalThis.T = { toPerson, toDate, toLinks, loreOf, mileOf, walked, MILES };', page);
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
  return { ...page.T, els };
}
const { toPerson, toDate, toLinks, loreOf, mileOf, MILES } = await open(null);

test('rows: commas in numbers, quotes in notes, a real 0, and blank days', () => {
  const p = toPerson('Flotsam', HEAD + '12/23/2026,"3,500",yes,"Mall, then ""home""",,"4,000"\n2026-12-24,0,no,,,\n12/25/2026,,,,,\n12/22/2026,9000,,,,\n');
  assert.equal(p.daily, 4000);
  assert.deepEqual([...p.days].map(d => [d.date, d.steps, d.gym]), [['2026-12-23', 3500, true], ['2026-12-24', 0, false]]);
  assert.equal(p.days[0].note, 'Mall, then "home"');
  assert.equal(p.diff, 3500 - 8000);
  assert.equal(toPerson('Notes', 'Something else\n'), null);
});
test('only web addresses become links', () => {
  assert.deepEqual([...toLinks('javascript:alert(1) data:text/html.x, www.youtube.com/a ftp://a.b')].map(l => l.url), ['https://www.youtube.com/a']);
});
test('20 lore exactly at the goal, never before', () => {
  const at = steps => toPerson('Jetsam', HEAD + `12/23/2026,${steps},,,,3000\n`);
  assert.equal(loreOf(at(173999)), '19.9');
  assert.equal(loreOf(at(174000)), '20');
  assert.equal(mileOf(at(500000)), MILES);
});
test('a date that does not exist is skipped', () => {
  for (const d of ['12/32/2026', '2026-12-32', '1/45/2027', '13/1/2026', '12/32', '2/30/27', '12/24/126', '12/', 'soon']) assert.equal(toDate(d), null, d);
  for (const d of ['12/31/2026', '2026-12-31']) assert.equal(toDate(d), '2026-12-31');
});
test('dates without a full year', () => {
  const want = { '12/24': '2026-12-24', '12/24/26': '2026-12-24', '1/5': '2027-01-05', '01/05/27': '2027-01-05', '2/18': '2027-02-18' };
  for (const [typed, date] of Object.entries(want)) assert.equal(toDate(typed), date, typed);
  assert.deepEqual([...toPerson('Flotsam', HEAD + '12/24,3000,,,,\n1/5,4000,,,,\n').days].map(d => d.date), ['2026-12-24', '2027-01-05']);
});
test('one mistyped date leaves the page working', async () => {
  const page = await open({ Flotsam: HEAD + '12/23/2026,3000,,,,\n12/32/2026,4000,,,,\n' }, '#Flotsam');
  assert.equal(page.els.notice.hidden, true);
  assert.match(page.els.stats.innerHTML, /<dt>Total steps<\/dt><dd>3,000<\/dd>/);
});
test('names and notes are shown as text', async () => {
  const page = await open({ '<img src=x>': HEAD + '12/23/2026,3000,,<b>hi</b>,,\n' });
  for (const e of Object.values(page.els)) assert.doesNotMatch(e.innerHTML, /<img src=x>|<b>hi/);
  assert.match(page.els.log.innerHTML, /&lt;b&gt;hi/);
});
test("when Google can't be reached the page says so", async () => {
  assert.match((await open(null)).els.notice.textContent, /Couldn't load the steps/);
});
