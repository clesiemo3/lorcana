// Tests for events/planner.js (the Ticket planner), with a made-up weekend and just enough of a browser.
//   node --test tests/planner.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CODE = readFileSync(new URL('../events/planner.js', import.meta.url), 'utf8');
const SIDE = {
  slug: 'dlc-test', name: 'DLC Test', dates: { fri: '2027-03-05', sat: '2027-03-06', sun: '2027-03-07' },
  on_demand: { quick: { fri: ['11:00', '19:00'], sat: ['11:00', '19:00'], sun: ['10:00', '17:00'] } },
  badge: [{ id: 'c', mains: ['m1', 'm2'], name: 'Competitor badge', cost: 85, tix: 2400 }, { id: 'a', mains: [], name: 'Attendee badge', cost: 35, tix: 2400 }],
  prize: [{ id: 'pack', name: 'Booster pack', tix: 600 }],
  side: [
    { id: 'm1', day: 'fri', time: '10:00', name: 'Main Event 1', kind: 'main', cost: 0, hours: 11, rounds: 8, day2: { day: 'sat', time: '09:00', hours: 10, label: 'Day 2' }, day2_tix: 10000 },
    { id: 'm2', day: 'sat', time: '09:30', name: 'Main Event 2', kind: 'main', cost: 0, hours: 11, rounds: 8 },
    { id: 's1', day: 'sat', time: '12:00', name: 'Core Constructed', cost: 25, hours: 3.5, rounds: 3, part: 1800, win: 1000 },
    { id: 's2', day: 'sun', time: '12:00', name: 'Team Trios', team: 3, cost: 75, hours: 3, rounds: 3, part: 600, win: 1000 },
    { id: 'o1', day: 'od', window: 'quick', name: 'On Demand Draft', cost: 35, hours: 4, setup: 1, rounds: 3, elim: true, win: 1800, loss: 600 },
  ],
};
const share = plan => Buffer.from(JSON.stringify(plan)).toString('base64url');

// Opens the planner page. `hash` is a shared link's code, `saved` this browser's last plan.
function open({ hash = '', saved } = {}) {
  const on = {}, store = new Map(saved ? [['planner:dlc-test', saved]] : []), copied = [];
  const page = vm.createContext({
    document: { getElementById: id => id === 'side-data' ? { textContent: JSON.stringify(SIDE) } : null, addEventListener: (k, f) => { on[k] = f; },
      createElement: () => ({}), head: { append() {} } },
    location: { hash: hash && '#s=' + hash, origin: 'https://example.com', pathname: '/x-tickets' },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    navigator: { clipboard: { writeText: async s => { copied.push(s); } } },
    confirm: () => true, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, setTimeout: () => 0, clearTimeout() {},
  });
  page.window = page;
  vm.runInContext(CODE, page);
  const click = data => on.click({ target: { closest: () => ({ dataset: data }) } });
  const set = (data, value) => on.change({ target: { dataset: data, value, closest: () => true } });
  return { view: () => page.Planner.view(), code: () => page.Planner.code(), click, set, saved: () => store.get('planner:dlc-test'), follow: code => page.Planner.fromHash(code),
    add: id => click({ pa: 'add', id }),
    items: () => JSON.parse(Buffer.from(page.Planner.code(), 'base64url'))[4].map(a => a[0]),
    sheet: () => { click({ pa: 'sheet' }); return copied.at(-1).split('\n').map(r => r.split('\t')); } };
}
const stat = (p, label) => p.view().match(new RegExp(`<div class="l">${label}</div><div class="v">([^<]*)`))[1];

test('a new plan has the first badge and its main event', () => {
  const p = open();
  assert.deepEqual(p.items(), ['m1']);
  assert.equal(stat(p, 'Cost'), '$85');
  assert.equal(stat(p, 'Prize Tix'), '2,400');
});
test('expected tix, team costs per player, and Day 2 only when it is made', () => {
  const p = open();
  p.add('s2');
  assert.equal(stat(p, 'Cost'), '$110');  // 85 + 75 / 3
  assert.equal(stat(p, 'Prize Tix'), '4,500');  // 2400 + 600 + 3 rounds at 50%
  p.click({ pa: 'sc', v: 'y' });
  assert.equal(stat(p, 'Prize Tix'), '14,500');
});
test('single elimination pays for the rounds you are expected to reach', () => {
  const p = open({ hash: share([1, 50, 'n', '', [['o1']]]) });
  assert.equal(stat(p, 'Prize Tix'), '2,100');  // 1800 * (.5 + .25 + .125) + 600 * (1 - .125)
  p.set({ pk: 'w', i: 0 }, '3');
  assert.equal(stat(p, 'Prize Tix'), '5,400');
  p.set({ pk: 'w', i: 0 }, '0');
  assert.equal(stat(p, 'Prize Tix'), '600');
});
test('something during Day 2 is added as a backup', () => {
  const p = open();
  p.add('s1');
  assert.match(p.view(), /Backup/);
  p.click({ pa: 'sc', v: 'y' });
  assert.match(p.view(), /Not in this scenario/);
});
test('one main event at a time, and the badge follows it', () => {
  const p = open();
  p.add('m2');
  assert.deepEqual(p.items(), ['m2']);
  p.set({ pk: 'badge' }, 'a');
  assert.deepEqual(p.items(), []);
});
test('a shared link rebuilds the same plan', () => {
  const p = open();
  p.add('s1'); p.add('o1'); p.click({ pa: 'custom' }); p.click({ pa: 'cq', id: 'pack', d: 1 });
  assert.equal(open({ hash: p.code() }).code(), p.code());
});

test('a link that was cut short shows the saved plan, and does not replace it', () => {
  const mine = share([1, 70, 'n', 'a', [['s1']]]);
  const p = open({ hash: 'WzEsNTAsIm', saved: mine });
  assert.deepEqual(p.items(), ['s1']);
  assert.equal(p.saved(), mine);
  assert.deepEqual(open({ hash: 'WzEsNTAsIm' }).items(), ['m1']);
});
const MINE = share([1, 70, 'n', 'a', [['s1']]]), THEIRS = share([1, 40, 'n', 'a', [['s2']]]);
test("a friend's plan opens next to yours, and changing it leaves yours alone", () => {
  const p = open({ hash: THEIRS, saved: MINE });
  assert.deepEqual(p.items(), ['s2']);
  assert.match(p.view(), /came from a link/);
  p.add('o1');
  assert.equal(p.saved(), MINE);
  const again = open({ hash: p.code(), saved: p.saved() });  // a reload
  assert.deepEqual(again.items(), ['s2', 'o1']);
  assert.match(again.view(), /came from a link/);
  p.click({ pa: 'mine' });
  assert.deepEqual(p.items(), ['s1']);
  assert.doesNotMatch(p.view(), /came from a link/);
  p.add('o1');
  assert.deepEqual(open({ saved: p.saved() }).items(), ['s1', 'o1']);
});
test("a friend's plan replaces yours only when you choose that", () => {
  const p = open({ saved: MINE });
  p.follow(THEIRS);  // pasted into the open page
  assert.equal(p.saved(), MINE);
  p.click({ pa: 'keep' });
  assert.deepEqual(open({ saved: p.saved() }).items(), ['s2']);
  assert.doesNotMatch(p.view(), /came from a link/);
});
test('no question when there is nothing of yours to lose', () => {
  const start = open().code();
  for (const saved of [undefined, start, THEIRS]) {
    const p = open({ hash: THEIRS, saved });
    assert.doesNotMatch(p.view(), /came from a link/);
    p.add('o1');
    assert.deepEqual(open({ saved: p.saved() }).items(), ['s2', 'o1']);
  }
});
test('nonsense in a link is left out', () => {
  const p = open({ hash: share([1, 50, 'n', '', [['constructor'], ['__proto__'], ['o1', '', 'a', 'someday', 'noon']], [['toString', 2]]]) });
  assert.deepEqual(p.items(), ['o1']);
  assert.doesNotMatch(p.view(), /NaN|undefined|\[native code\]/);
});
test('adding an event twice keeps one', () => {
  const p = open();
  p.add('s1'); p.add('s1'); p.add('o1'); p.add('o1');
  assert.deepEqual(p.items(), ['m1', 's1', 'o1', 'o1']);  // On Demand can be played again
});
test("names from a link can't become formulas in someone's sheet", () => {
  const evil = '=IMPORTXML("https://example.com","//a")';
  const rows = open({ hash: share([1, 50, 'n', '', [['c', '', 'a', 'sat', '12:00', 1, -1, evil, 1, 0, 0]], [['c', 1, '+1 mat', 100]]]) }).sheet();
  assert.ok(rows.some(r => r[3] === "'" + evil));
  assert.ok(rows.some(r => r[3] === "'+1 mat"));
  assert.ok(!rows.some(r => /^[=+@-]/.test(r[3] || '')));
});
test("a set record doesn't turn into a date in the sheet", () => {
  const p = open({ hash: share([1, 50, 'n', '', [['s1', 2]]]) });
  assert.equal(p.sheet()[1].at(-1), 'Record 2-1');
});
