// "Can I still make it?" (draft_tools/still-in.html) against the real main events of DLC London and DLC Tampa.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = f => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
const model = new Function(`${read('../events/model.js')};return model`)();
const engine = read('../draft_tools/still-in.html').match(/<script id="engine">([\s\S]*?)<\/script>/)[1];
const { GOALS, CUT, rng, newTally, simulate, chances, finals, finishing } =
  new Function(`${engine};return { GOALS, CUT, rng, newTally, simulate, chances, finals, finishing }`)();

const EVENTS = ['dlc-london-2026', 'dlc-tampa-2026'].flatMap(slug => ['me1', 'me2'].map((kind, i) => {
  const m = model(JSON.parse(read(`../events/data/${slug}.json`)).divisions[i], 'dlc');
  return { name: `${slug} ${kind}`, kind, m, tally: simulate(newTally(kind, m.played), 200, rng(1)) };
}));
const points = c => c.W * 3 + c.D;

test('cutoffs and Day 2 sizes match the real events', () => {
  let exact = 0;
  for (const { name, m, tally } of EVENTS) {
    const real = [...m.players.values()].map(p => points(p.swiss)).sort((a, b) => b - a);
    GOALS.forEach((g, j) => {
      const likely = Number(Object.entries(tally.lines[j]).sort((a, b) => b[1] - a[1])[0][0]);
      assert.ok(Math.abs(likely - real[g - 1]) <= 2, `${name} top ${g}: ${likely}, really ${real[g - 1]}`);
      exact += likely === real[g - 1];
    });
    const day2 = tally.day2 / tally.runs;
    assert.ok(Math.abs(day2 / m.day2.size - 1) < 0.1, `${name} Day 2: ${day2}, really ${m.day2.size}`);
  }
  assert.ok(exact >= 11, `only ${exact} of 16 cutoffs exact`);
});

test('things given a chance happen about that often', () => {
  const bins = GOALS.map(() => Array.from({ length: 5 }, () => [0, 0, 0]));
  for (const { kind, m, tally } of EVENTS) {
    const rounds = m.rounds.filter(r => !r.ph.elim && r.ms.length);
    const swiss = p => p.res.filter(x => x.out && !x.m.r.ph.elim).length;
    const all = [...m.players.values()].sort((a, b) => (a.st?.rank ?? 1e9) - (b.st?.rank ?? 1e9));
    const real = all.map(p => points(p.swiss)).sort((a, b) => b - a);
    for (const p of all) {
      const mine = points(p.swiss);
      if (swiss(p) < (mine >= CUT ? rounds.length : 8)) continue;  // left early
      for (let r = 1; r < rounds.length; r++) {
        const c = m.recThrough(p, rounds[r - 1].i, false);
        if (c.W + c.L + c.D !== r) continue;
        const said = chances(tally, c.W, c.L, c.D).goals;
        GOALS.forEach((g, j) => {
          // Players tied on the cutoff share the places left.
          const above = real.filter(x => x > mine).length, tied = real.filter(x => x === mine).length;
          const b = bins[j][Math.min(4, Math.floor(said[j] * 5))];
          b[0]++; b[1] += said[j]; b[2] += Math.min(1, Math.max(0, (g - above) / tied));
        });
      }
    }
  }
  bins.forEach((bs, j) => bs.forEach(([n, said, was]) => {
    if (n >= 100) assert.ok(Math.abs(said - was) / n < 0.12, `top ${GOALS[j]}: said ${said / n}, was ${was / n} (${n})`);
  }));
});

test('Day 2 is exact', () => {
  const t = EVENTS[0].tally;
  assert.ok(Math.abs(chances(t, 6, 0, 0).day2 - 1) < 1e-9);
  assert.equal(chances(t, 0, 3, 0).day2, 0);
  assert.ok(Math.abs([...finals(t, 3, 1, 0)].reduce((s, [, x]) => s + x, 0) - 1) < 1e-9);
  // 5-2: win the last round. A draw leaves 16 points, two short.
  assert.ok(Math.abs(chances(t, 5, 2, 0).day2 - 0.5 * (1 - 0.013)) < 1e-9);
});

test('more points and smaller goals never look worse', () => {
  for (const { tally, kind } of EVENTS) {
    for (let w = 0; w <= 8; w++) for (let l = 0; w + l <= 8; l++) {
      const { goals } = chances(tally, w, l, 0);
      for (let j = 1; j < 4; j++) assert.ok(goals[j] >= goals[j - 1] - 1e-9);
      assert.ok(chances(tally, w, l, 0, 0.6).goals[2] >= goals[2] - 1e-9);
    }
    const end = kind === 'me1' ? 45 : 33;
    assert.ok(finishing(tally, 0, 0, end)[0] > 0.99);
  }
});

test('nobody draws the last round when a draw locks in nothing', () => {
  const { last, lastDraws } = EVENTS[0].tally;  // Main Event 1: 33 points draw into top 32; 31 can still be passed
  assert.ok(lastDraws[33] / last[33] > 0.5);
  assert.ok(lastDraws[31] / last[31] < 0.05);
});
