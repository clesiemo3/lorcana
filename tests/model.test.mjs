// Tests for events/model.js, the results logic inside every event page.
//   node --test tests/model.test.mjs
// Expected answers are worked out here from the match results alone (the "referee" below), never
// copied from the page. Finished events in events/data/ are the fixtures; the made-up ones use
// placeholder names. Nothing here goes online.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const here = new URL('.', import.meta.url);
const read = path => readFileSync(new URL(path, here), 'utf8');
const { model, bracket, bracketOrder } = new Function(`${read('../events/model.js')}\nreturn { model, bracket, bracketOrder };`)();

const BYE = 1, DRAW = 2, DLOSS = 4, DONE = 16;
const FLOOR = 0.33;
const EVENTS = ['ccq-collector-store-2026-12', 'dlc-london-2026', 'dlc-tampa-2026'].map(slug => JSON.parse(read(`../events/data/${slug}.json`)));
const DIVISIONS = EVENTS.flatMap(ev => ev.divisions.map(div => ({ name: `${ev.name}: ${div.name}`, kind: ev.kind, div })));
const each = (title, fn, list = DIVISIONS) => { for (const d of list) test(`${title} · ${d.name}`, () => fn(d)); };
const isElim = (div, r) => div.phases[div.rounds[r].phase].elim;

// ---- the referee: Play Hub's rules, applied to raw match rows -------------------
// A match row is [round, table, player a, player b, winner, winner's games, loser's games, flags].
function referee(div, through = Infinity) {
  const log = new Map();  // player id -> [{ r, opp, pts, won, games, unsure }]
  const add = (id, x) => { if (id != null) log.has(id) ? log.get(id).push(x) : log.set(id, [x]); };
  for (const [r, , a, b, w, gw, gl, f] of div.matches) {
    if (r > through) continue;
    const need = (div.phases[div.rounds[r].phase].best_of + 1) / 2;
    for (const [me, opp] of [[a, b], [b, a]]) {
      if (f & BYE) add(me, { r, opp: null, res: 'W', pts: 3, won: 2, games: 2 });
      // A drawn third game isn't in the data, so game percentages can't be checked for these.
      else if (f & DRAW) add(me, { r, opp, res: 'D', pts: 1, won: gw, games: gw + gl, unsure: true });
      else if (f & DLOSS) add(me, { r, opp, res: 'L', pts: 0, won: 0, games: 0 });
      else if (w != null) add(me, { r, opp, res: w === me ? 'W' : 'L', pts: w === me ? 3 : 0, won: w === me ? gw : gl, games: gw + gl, unsure: gw < need });
    }
  }
  const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
  const mean = xs => xs.length ? sum(xs, x => x) / xs.length : FLOOR;
  const of = id => log.get(id) || [];
  const matchWin = id => Math.max(FLOOR, sum(of(id), x => x.pts) / (3 * of(id).length));
  const gameWin = id => { const g = sum(of(id), x => x.games); return g ? Math.max(FLOOR, sum(of(id), x => x.won) / g) : FLOOR; };
  const opps = id => [...new Set(of(id).map(x => x.opp).filter(x => x != null))];  // a rematch counts once
  const unsure = id => of(id).some(x => x.unsure);
  return {
    ids: [...log.keys()], of, points: id => sum(of(id), x => x.pts),
    record: id => { const c = { W: 0, L: 0, D: 0 }; for (const x of of(id)) c[x.res]++; return c; },
    omw: id => mean(opps(id).map(matchWin)),
    gw: id => unsure(id) ? null : gameWin(id),
    ogw: id => opps(id).some(unsure) ? null : mean(opps(id).map(gameWin)),
  };
}
const round8 = x => Math.round(x * 1e8) / 1e8;
const close = (got, want, msg) => assert.ok(Math.abs(got - want) <= 1.1e-8, `${msg}: got ${got}, expected ${want}`);

// A finished division as it looked partway: rounds up to `r` only, no standings unless given.
function asOf(div, r, { standings = null, out = {}, matches } = {}) {
  return { ...div, status: 'inProgress', standings, out, rounds: div.rounds.slice(0, r + 1), matches: matches || div.matches.filter(m => m[0] <= r) };
}

// ---- made-up events ---------------------------------------------------------------
const phase = (o = {}) => ({ name: 'Phase 1', elim: false, status: 'IN_PROGRESS', planned: 8, cut: null, best_of: 3, ...o });
function made({ phases = [phase()], rounds, matches, n = 8, ...rest }) {
  const count = {};
  return {
    id: 1, name: 'Made up', status: 'inProgress', phases, matches, standings: null, seeds: {}, out: {}, inks: {},
    rounds: rounds.map((ph, i) => ({ id: 100 + i, n: count[ph] = (count[ph] || 0) + 1, phase: ph, status: 'COMPLETE', standings: true })),
    people: Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, [`Player ${i + 1}`, null]])), ...rest,
  };
}
const win = (r, a, b, gl = 0) => [r, 1, a, b, a, 2, gl, DONE];
const open = (r, a, b) => [r, 1, a, b, null, 0, 0, 0];
const draw = (r, a, b) => [r, 1, a, b, null, 1, 1, DONE | DRAW];
const bye = (r, a) => [r, null, a, null, a, 0, 0, DONE | BYE];
const noShow = (r, a) => [r, null, a, null, null, 0, 0, DONE | DLOSS];
const row = (id, rank, pts, dropped = 0) => [id, rank, 0, 0, 0, pts, 0.5, 0.5, 0.5, dropped];
const names = ps => ps.map(p => p && +p.uid);

describe('standings of finished events', () => {
  each('records and points include top cut', ({ div, kind }) => {
    const m = model(div, kind), ref = referee(div);
    assert.ok(ref.ids.length > 30);
    for (const id of ref.ids) {
      const p = m.get(id);
      assert.deepEqual(p.rec, ref.record(id), `record of ${id}`);
      assert.equal(m.points(p), ref.points(id), `points of ${id}`);
    }
  });
  each('tiebreakers shown are the ones the match results give', ({ div, kind }) => {
    const m = model(div, kind), ref = referee(div), checked = { omw: 0, gw: 0, ogw: 0 };
    for (const id of ref.ids) for (const k of ['omw', 'gw', 'ogw']) {
      const want = ref[k](id), st = m.get(id).st;
      if (want == null || !st) continue;
      close(st[k], want, `${k} of ${id}`);
      assert.equal(st[k], round8(st[k]), '8 decimals');
      assert.ok(st[k] >= FLOOR);
      checked[k]++;
    }
    assert.equal(checked.omw, ref.ids.filter(id => m.get(id).st).length);
    assert.ok(checked.gw > 20 && checked.ogw > 5, JSON.stringify(checked));
  });
  each('ranks have no gaps', ({ div, kind }) => {
    const ps = model(div, kind).ranked.filter(p => p.st);
    assert.deepEqual(ps.map(p => p.rank), ps.map((_, i) => i + 1));
  });
  each('ranks when Swiss players went out follow points, then OMW', ({ div, kind }) => {
    // Play Hub freezes those ranks but keeps moving the OMW%, so compare with the round they went out.
    const m = model(div, kind), byEnd = new Map();
    for (const p of m.players.values()) if (p.out && !p.out.r.ph.elim) byEnd.has(p.out.r.i) ? byEnd.get(p.out.r.i).push(p) : byEnd.set(p.out.r.i, [p]);
    assert.ok(byEnd.size);
    for (const [r, ps] of byEnd) {
      const ref = referee(div, r);
      ps.sort((a, b) => a.out.rank - b.out.rank);
      for (const p of ps) {
        assert.equal(p.out.pts, ref.points(+p.uid));
        close(p.out.omw, ref.omw(+p.uid), `OMW of ${p.uid} after round ${r + 1}`);
      }
      for (let i = 1; i < ps.length; i++) {
        const [a, b] = [ps[i - 1].out, ps[i].out];
        assert.ok(a.pts > b.pts || (a.pts === b.pts && a.omw >= b.omw), `#${a.rank} over #${b.rank} after round ${r + 1}`);
      }
    }
  });
  each('player count is people paired at least once', ({ div, kind }) => {
    const paired = new Set(div.matches.flatMap(x => [x[2], x[3]]).filter(x => x != null));
    assert.equal(model(div, kind).played, paired.size);
  });
  test('a CCQ with 170 sign-ups had 146 players', () => assert.equal(model(EVENTS[0].divisions[0]).played, 146));
});

describe('standings during an event', () => {
  each('after every Swiss round, before Play Hub posts standings', ({ div, kind }) => {
    for (let r = 0; r < div.rounds.length && !isElim(div, r); r++) {
      const m = model(asOf(div, r), kind), ref = referee(div, r);
      assert.equal(m.settled, r);
      for (const id of ref.ids) {
        assert.deepEqual(m.get(id).rec, ref.record(id), `round ${r + 1}, record of ${id}`);
        assert.equal(m.points(m.get(id)), ref.points(id));
      }
      const pts = m.ranked.map(p => m.points(p));
      assert.deepEqual(pts, [...pts].sort((a, b) => b - a));
    }
  });
  test('a round in progress counts only once every table reports', () => {
    const div = made({ n: 4, rounds: [0, 0], matches: [win(0, 1, 2), win(0, 3, 4), win(1, 1, 3), open(1, 2, 4)] });
    let m = model(div);
    assert.deepEqual(m.get(1).rec, { W: 1, L: 0, D: 0 });
    assert.equal(m.live.label, 'Round 2');
    m = model({ ...div, matches: [...div.matches.slice(0, 3), draw(1, 2, 4)] });
    assert.deepEqual([1, 2, 3, 4].map(i => m.points(m.get(i))), [6, 1, 3, 1]);
    assert.equal(m.live, null);
  });
  test('a no-show counts as a loss, a bye as a win, and both count as playing', () => {
    const m = model(made({ n: 5, rounds: [0], matches: [win(0, 1, 2), bye(0, 3), noShow(0, 4)] }));
    assert.deepEqual(m.get(4).rec, { W: 0, L: 1, D: 0 });
    assert.deepEqual(m.get(3).rec, { W: 1, L: 0, D: 0 });
    assert.equal(m.played, 4);  // player 5 signed up and was never paired
  });
  test('results ahead of the posted standings reorder by points, then by the last ranks', () => {
    const div = made({ n: 4, rounds: [0, 0], matches: [win(0, 1, 2), win(0, 3, 4), win(1, 3, 1), win(1, 4, 2)],
      standings: { round: 0, rows: [row(1, 1, 3), row(3, 2, 3), row(4, 3, 0), row(2, 4, 0)] } });
    const m = model(div);
    assert.deepEqual(names(m.ranked), [3, 1, 4, 2]);
    assert.deepEqual(m.ranked.map(p => p.rank), [1, 2, 3, 4]);
    assert.deepEqual(m.ranked.map(p => m.points(p)), [6, 3, 3, 0]);
  });
  const cut = [phase({ planned: 1 }), phase({ elim: true, planned: 2, cut: 4 })];
  test('during the top cut, points keep up with the record', () => {
    const m = model(made({ n: 4, phases: cut, rounds: [0, 1], matches: [win(0, 1, 2), win(0, 3, 4), win(1, 1, 4), open(1, 3, 2)],
      standings: { round: 0, rows: [row(1, 1, 3), row(3, 2, 3), row(2, 3, 0), row(4, 4, 0)] } }));
    const p = m.get(1);
    assert.deepEqual(p.rec, { W: 2, L: 0, D: 0 });
    assert.equal(m.points(p), 6);
  });
});

describe('Day 2', () => {
  const dlcMains = DIVISIONS.filter(d => d.kind === 'dlc' && d.div.phases.filter(p => !p.elim).length === 2);
  each('before Day 2 is paired, 18 match points makes the cut', ({ div, kind }) => {
    const end = div.rounds.findLastIndex(r => r.phase === 0), ref = referee(div, end);
    const m = model(asOf(div, end), kind);
    assert.deepEqual(names([...m.day2]).sort(), ref.ids.filter(id => ref.points(id) >= 18).sort());
    // Everyone who was then paired is in it; the only extras are people who left with 18 points.
    const real = names([...model(div, kind).day2]);
    assert.ok(real.length > 40 && real.every(id => m.day2.has(m.get(id))));
  }, dlcMains);
  test('18 points is in, 17 is out, 5 wins and 3 draws is in, and dropped players are out', () => {
    // Rounds 1-8: player 1 goes 6-2 (18), 2 goes 5-2-1 (16), 3 goes 5-0-3 (18), 4 goes 5-1-2 (17), 5 goes 6-2 and drops.
    const runs = { 1: 'WWWWWWLL', 2: 'WWWWWDLL', 3: 'WWWWWDDD', 4: 'WWWWWDDL', 5: 'WWWWWWLL' };
    const matches = Object.entries(runs).flatMap(([id, s]) => [...s].map((c, r) => {
      const foe = 10 * id + r;
      return c === 'W' ? win(r, +id, foe) : c === 'L' ? win(r, foe, +id) : draw(r, +id, foe);
    }));
    const div = made({ phases: [phase(), phase({ planned: 7 })], rounds: Array(8).fill(0), matches,
      standings: { round: 7, rows: [row(1, 1, 18), row(5, 2, 18, 1)] } });
    assert.deepEqual(names([...model(div, 'dlc').day2]).sort(), [1, 3]);
    assert.equal(model(asOf(div, 6), 'dlc').day2.size, 0);  // not known before round 8 is over
    assert.equal(model(div, 'ccq').day2.size, 0);
  });
});

describe('brackets', () => {
  const withCut = DIVISIONS.filter(d => d.div.phases.some(p => p.elim));
  test('seeding: 1v8, 4v5, 2v7, 3v6, with 1 and 2 on opposite sides', () => {
    assert.deepEqual(bracketOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
    assert.deepEqual(bracketOrder(4), [1, 4, 2, 3]);
    assert.deepEqual(bracketOrder(2), [1, 2]);
    const o = bracketOrder(16);
    for (let i = 0; i < 16; i += 2) assert.equal(o[i] + o[i + 1], 17);
  });
  each('seeds are the final Swiss ranks', ({ div }) => {
    const swissEnd = div.rounds.findLastIndex((_, r) => !isElim(div, r)), ref = referee(div, swissEnd);
    const size = div.phases.find(p => p.elim).cut;
    const bySeed = Object.entries(div.seeds).sort((a, b) => a[1] - b[1]).map(([id]) => +id);
    assert.deepEqual(Object.values(div.seeds).sort((a, b) => a - b), Array.from({ length: size }, (_, i) => i + 1));
    const key = id => ref.points(id) + round8(ref.omw(id));
    for (let i = 1; i < size; i++) assert.ok(key(bySeed[i - 1]) >= key(bySeed[i]), `seed ${i} over seed ${i + 1}`);
    const worst = key(bySeed[size - 1]);
    const above = ref.ids.filter(id => !(id in div.seeds) && key(id) > worst);
    assert.deepEqual(above, [], 'nobody outside the cut was ahead of the last seed');
  }, withCut);
  each('the first round is 1v8, 4v5…, each match has two real winners before it, and the champion is right', ({ div, kind }) => {
    const m = model(div, kind), { slots, winner } = bracket(m), size = m.cutPhase.cut;
    assert.deepEqual(slots.map(s => s.length), Array.from({ length: Math.log2(size) }, (_, j) => size / 2 ** (j + 1)));
    assert.deepEqual(slots[0].flatMap(s => s.ps.map(p => div.seeds[p.uid])), bracketOrder(size));
    for (let j = 1; j < slots.length; j++) slots[j].forEach((s, i) => {
      assert.ok(s.m, 'every match was played');
      assert.deepEqual(names(s.ps), names([winner(slots[j - 1][2 * i]), winner(slots[j - 1][2 * i + 1])]));
    });
    const last = div.matches.filter(x => x[0] === div.rounds.length - 1);
    assert.equal(last.length, 1);
    const champ = winner(slots.at(-1)[0]);
    assert.equal(+champ.uid, last[0][4]);
    assert.equal(champ.finish, 'Champion');
    // How far each player got, from their last top cut match.
    const count = {};
    for (const p of m.players.values()) if (p.finish) count[p.finish] = (count[p.finish] || 0) + 1;
    const want = { Champion: 1, Finalist: 1 };
    for (let k = 4; k <= size; k *= 2) want[`Top ${k}`] = k / 2;
    assert.deepEqual(count, want);
  }, withCut);

  // Players 1-8 are seeds 1-8. Higher seeds win unless said otherwise.
  const phases = [phase({ planned: 1, status: 'COMPLETE' }), phase({ elim: true, planned: 3, cut: 8 })];
  const swiss = [win(0, 1, 5), win(0, 2, 6), win(0, 3, 7), win(0, 4, 8)];
  const standings = { round: 0, rows: [1, 2, 3, 4, 5, 6, 7, 8].map(i => row(i, i, i < 5 ? 3 : 0)) };
  const seeds = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map(i => [i, i]));
  const cutEvent = (rounds, cut, more = {}) => model(made({ phases, standings, seeds, rounds: [0, ...Array(rounds).fill(1)], matches: [...swiss, ...cut], ...more }));
  const qf = [win(1, 3, 6), win(1, 5, 4), win(1, 1, 8), win(1, 7, 2)];  // in no particular order

  test('winners move on before the next round is paired', () => {
    const { slots } = bracket(cutEvent(1, [qf[0], qf[1], qf[2], open(1, 2, 7)]));
    assert.deepEqual(slots[0].map(s => names(s.ps)), [[1, 8], [4, 5], [2, 7], [3, 6]]);
    assert.deepEqual(slots[1].map(s => names(s.ps)), [[1, 5], [null, 3]]);
    assert.deepEqual(slots[2].map(s => names(s.ps)), [[null, null]]);
  });
  test('a half-played semifinal round, with players listed either way round', () => {
    const { slots, winner } = bracket(cutEvent(2, [...qf, win(2, 5, 1), open(2, 3, 7)]));
    assert.deepEqual(slots[1].map(s => names(s.ps)), [[1, 5], [7, 3]]);
    assert.deepEqual(names(slots[2][0].ps), [5, null]);
    assert.equal(winner(slots[2][0]), null);
  });
  test('a missing opponent: the bye moves on', () => {
    const { slots } = bracket(cutEvent(1, [bye(1, 1), ...qf.filter(x => x[2] !== 1)]));
    assert.deepEqual(names(slots[0][0].ps), [1, null]);
    assert.deepEqual(slots[1].map(s => names(s.ps)), [[1, 5], [7, 3]]);
  });
  test('an alternate without a seed takes the empty place', () => {
    const { 2: _, ...rest } = seeds;
    const { slots } = bracket(cutEvent(1, [win(1, 9, 7), open(1, 1, 8), open(1, 3, 6), open(1, 4, 5)], { seeds: rest, n: 9 }));
    assert.deepEqual(slots[0].map(s => names(s.ps).sort()), [[1, 8], [4, 5], [7, 9], [3, 6]]);
  });
  test('finishes say how far a player has got so far', () => {
    const tags = m => [1, 2, 3, 4, 5, 6, 7, 8].map(i => m.get(i).finish);
    assert.deepEqual(tags(cutEvent(1, qf.map(x => open(1, x[2], x[3])))), Array(8).fill('Top 8'));
    // Semifinals: 5 beat 1; 3 and 7 are still playing.
    assert.deepEqual(tags(cutEvent(2, [...qf, win(2, 5, 1), open(2, 3, 7)])),
      ['Top 4', 'Top 8', 'Top 4', 'Top 8', 'Finalist', 'Top 8', 'Top 4', 'Top 8']);
    assert.deepEqual(tags(cutEvent(3, [...qf, win(2, 5, 1), win(2, 7, 3), win(3, 7, 5)])),
      ['Top 4', 'Top 8', 'Top 4', 'Top 8', 'Finalist', 'Top 8', 'Champion', 'Top 8']);
  });
  test('the projected cut leaves out players who dropped', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => row(i, i, 3, i === 3 ? 1 : 0));
    const m = model(made({ n: 9, phases, rounds: [0], matches: [...swiss, bye(0, 9)], standings: { round: 0, rows } }));
    assert.deepEqual(names(m.projected()), [1, 2, 4, 5, 6, 7, 8, 9]);
  });
  test('a top cut round that exists but is not paired yet is not a bracket', () => {
    assert.equal(cutEvent(1, []).cutPaired, false);
    assert.equal(cutEvent(1, qf).cutPaired, true);
  });
});

describe('Best of Ink', () => {
  const bestOf = m => { const best = {}; for (const p of m.pairOrder) if (p.inkKey) best[p.inkKey] ??= p; return best; };
  each('best player of every pair, from the round its last player went out', ({ div, kind }) => {
    const m = model(div, kind), best = bestOf(m), refs = new Map(), pairs = {};
    const refAt = r => refs.get(r) || refs.set(r, referee(div, r)).get(r);
    for (const id of referee(div).ids) {
      const inks = div.inks[id]; if (!inks) continue;
      // Out when they lose a top cut match; in Swiss, at the end of the phase they last played in.
      const last = Math.max(...div.matches.filter(x => x[2] === id || x[3] === id).map(x => x[0]));
      const end = isElim(div, last) ? last : div.rounds.findLastIndex(r => r.phase === div.rounds[last].phase);
      (pairs[inks.split('/').sort().join('/')] ||= []).push({ id, end });
    }
    assert.ok(Object.keys(pairs).length > 5);
    for (const [pair, ps] of Object.entries(pairs)) {
      const end = Math.max(...ps.map(p => p.end)), ref = refAt(end);
      const finalists = ps.filter(p => p.end === end).map(p => p.id);
      const p = best[Object.keys(best).find(k => k.split('/').sort().join('/') === pair)];
      assert.ok(finalists.includes(+p.uid), `${pair}: ${p.uid} went out earlier`);
      if (end === div.rounds.length - 1 && isElim(div, end)) {
        const champ = div.matches.find(x => x[0] === end)[4];
        if (finalists.includes(champ)) { assert.equal(+p.uid, champ, pair); continue; }
      }
      const key = id => ref.points(id) + round8(ref.omw(id));
      const top = Math.max(...finalists.map(key));
      assert.ok(key(+p.uid) >= top - 1e-9, `${pair}: ${p.uid} (${key(+p.uid)}) but the top is ${top}`);
    }
  }, DIVISIONS.filter(d => Object.keys(d.div.inks).length));

  const inks = { 1: 'Ruby/Amber', 2: 'Amber/Ruby', 3: 'Steel/Amber', 4: 'Amber/Steel' };
  const phases = [phase({ planned: 1 }), phase({ planned: 1 })];
  test('later standings do not reorder players who are already out', () => {
    // 1 and 2 went out after round 1, 1 ahead. The final standings have 2 ahead.
    const m = model(made({ n: 4, phases, inks, status: 'complete', rounds: [0, 1], matches: [win(0, 3, 1), win(0, 4, 2), win(1, 3, 4)],
      standings: { round: 1, rows: [row(3, 1, 6), row(4, 2, 3), row(2, 3, 0), row(1, 4, 0)] },
      out: { 1: [0, 3, 0, .6, .5, .5], 2: [0, 4, 0, .5, .5, .5], 3: [1, 1, 6, .5, .5, .5], 4: [1, 2, 3, .5, .5, .5] } }));
    assert.equal(+bestOf(m)['Amber/Ruby'].uid, 1);
    assert.equal(m.ranked.findIndex(p => p.uid === '2') < m.ranked.findIndex(p => p.uid === '1'), true);
  });
  test('a player still in is ahead of a better rank that is out', () => {
    const m = model(made({ n: 4, phases, inks, rounds: [0, 1], matches: [win(0, 1, 3), win(0, 4, 2), open(1, 2, 4)],
      standings: { round: 0, rows: [row(1, 1, 3), row(4, 2, 3), row(2, 3, 0), row(3, 4, 0)] },
      out: { 1: [0, 1, 3, .6, .5, .5], 3: [0, 4, 0, .5, .5, .5] } }));
    assert.equal(+bestOf(m)['Amber/Ruby'].uid, 2);
  });
  test('while everyone is in, it is the current rank', () => {
    const m = model(made({ n: 4, phases, inks, rounds: [0], matches: [win(0, 2, 3), win(0, 1, 4)],
      standings: { round: 0, rows: [row(2, 1, 3), row(1, 2, 3), row(3, 3, 0), row(4, 4, 0)] } }));
    assert.equal(+bestOf(m)['Amber/Ruby'].uid, 2);
  });
});

test('the popup and the share image show the same points as the standings', () => {
  // Between top cut rounds Play Hub's posted points lag; model.points adds the wins since, the raw ones don't.
  const page = readFileSync(new URL('../events/template.html', import.meta.url), 'utf8');
  assert.equal(page.split('DM().points(p)').length - 1, 2);
  assert.doesNotMatch(page, /\bs\.pts\b/);
});
