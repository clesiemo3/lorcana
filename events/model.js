// What an event page works out from a division's data (update.py): records, ranks, Best of Ink
// order, Day 2, top cut finishes and the bracket. No page or browser code here: build.py puts
// this file inside each event page, and tests/model.test.mjs runs it in Node.
const BYE = 1, DRAW = 2, DLOSS = 4, FEATURE = 8, DONE = 16;
const DAY2_POINTS = 18;  // a DLC's Day 2 cut, in match points
const INK_ORDER = ['Amber', 'Amethyst', 'Emerald', 'Ruby', 'Sapphire', 'Steel'];

function model(div, kind) {
  const players = new Map();
  const get = uid => {
    if (uid == null) return null;
    uid = String(uid);
    let p = players.get(uid);
    if (!p) {
      const [name, pic] = div.people[uid] || [`Player ${uid}`, null];
      const inks = (div.inks[uid] || '').split('/').filter(Boolean).sort((a, b) => INK_ORDER.indexOf(a) - INK_ORDER.indexOf(b));
      p = { uid: String(uid), name, pic, inks, inkKey: inks.join('/'), st: null, res: [], rec: { W: 0, L: 0, D: 0 } };
      players.set(uid, p);
    }
    return p;
  };
  Object.keys(div.people).forEach(get);
  const rounds = div.rounds.map((r, i) => ({ ...r, i, ph: div.phases[r.phase] || {}, ms: [] }));
  // Round labels: Swiss rounds by number; top cut rounds by how many are left.
  const elimRounds = rounds.filter(r => r.ph.elim);
  for (const r of rounds) {
    if (!r.ph.elim) { r.label = `Round ${r.n}`; r.short = `R${r.n}`; continue; }
    const j = elimRounds.filter(x => x.phase === r.phase).indexOf(r);
    const size = (r.ph.cut || 8) / 2 ** j;
    r.label = size <= 2 ? 'Final' : size === 4 ? 'Semifinals' : size === 8 ? 'Quarterfinals' : `Top ${size}`;
    r.short = size <= 2 ? 'F' : size === 4 ? 'SF' : size === 8 ? 'QF' : `T${size}`;
  }
  const matches = div.matches.map(([ri, table, a, b, w, gw, gl, f]) => {
    const m = { r: rounds[ri], table, a: get(a), b: get(b), w: w == null ? null : String(w), gw, gl, f,
      bye: !!(f & BYE), draw: !!(f & DRAW), dloss: !!(f & DLOSS), feature: !!(f & FEATURE), done: !!(f & DONE) || w != null };
    m.r.ms.push(m);
    for (const [me, opp] of [[m.a, m.b], [m.b, m.a]]) {
      if (!me) continue;
      let out = null;
      if (m.bye) out = 'W';
      else if (m.draw) out = 'D';
      else if (m.dloss) out = 'L';
      else if (m.w) out = m.w === me.uid ? 'W' : 'L';
      const games = m.w ? (m.w === me.uid ? [gw, gl] : [gl, gw]) : null;
      me.res.push({ m, opp, out, games });
    }
    return m;
  });
  // Swiss records count rounds that are fully reported, so everyone has played
  // the same number of rounds; a round in progress shows in pairings, not here.
  // Records shown (p.rec) add every reported top cut match, as Play Hub's
  // final points do; p.swiss and p.cut split them for the player popup.
  let settled = -1;
  for (const r of rounds) {
    if (r.ph.elim || !r.ms.length) continue;
    if (!r.ms.every(x => x.done)) break;
    settled = r.i;
  }
  const recThrough = (p, ri, elim = true) => {
    const c = { W: 0, L: 0, D: 0 };
    for (const x of p.res) if (x.out && (elim || !x.m.r.ph.elim) && x.m.r.i <= ri) c[x.out]++;
    return c;
  };
  for (const p of players.values()) {
    p.swiss = recThrough(p, settled, false);
    p.cut = { W: 0, L: 0, D: 0 };
    for (const x of p.res) if (x.out && x.m.r.ph.elim) p.cut[x.out]++;
    p.rec = { W: p.swiss.W + p.cut.W, L: p.swiss.L + p.cut.L, D: p.swiss.D + p.cut.D };
  }
  const live = rounds.find(r => !r.ph.elim && r.ms.length && r.i > settled) || null;
  const st = div.standings;
  if (st) for (const row of st.rows) {
    const p = get(row[0]); if (!p) continue;
    p.st = { rank: row[1], W: row[2], L: row[3], D: row[4], pts: row[5], omw: row[6], gw: row[7], ogw: row[8], dropped: !!row[9] };
  }
  // Rank by Play Hub's standings; players without one go after, by points. Once a round has fully
  // reported but Play Hub hasn't posted its standings, points are ahead of those ranks: go by points,
  // then the last ranks, and number the places ourselves (p.rank) until the new standings arrive.
  const pts = p => p.rec.W * 3 + p.rec.D;
  const newer = !!st && settled > st.round;
  const ranked = [...players.values()].sort((a, b) => (newer ? pts(b) - pts(a) : 0) || (a.st?.rank ?? 1e9) - (b.st?.rank ?? 1e9) || pts(b) - pts(a) || a.name.localeCompare(b.name));
  ranked.forEach((p, i) => { p.rank = newer ? i + 1 : p.st?.rank ?? null; });
  // Standing when they were eliminated (update.py `out`), and the order Best of Ink uses: whoever
  // lasted longest, then rank at the end of the round they went out. Players still in come first.
  const outs = div.out || {}, anyOut = Object.keys(outs).length > 0;
  for (const [uid, o] of Object.entries(outs)) {
    const p = get(uid); if (p) p.out = { r: rounds[o[0]], rank: o[1], pts: o[2], omw: o[3], gw: o[4], ogw: o[5] };
  }
  const stage = p => p.out ? p.out.r.i : anyOut && (!p.res.length || div.status === 'complete') ? -1 : 1e6;
  const pairOrder = [...ranked].sort((a, b) => stage(b) - stage(a) || (a.out && b.out ? a.out.rank - b.out.rank : 0));
  // Top cut finishes, as far as each player has got: winning a quarterfinal makes the Top 4.
  // The top cut phase is on Play Hub from the start, so it's known before it's paired.
  const elimPhases = div.phases.map((p, i) => p.elim ? i : -1).filter(i => i >= 0);
  const lastElim = elimPhases.length ? elimPhases[elimPhases.length - 1] : null;
  const cutRounds = rounds.filter(r => r.phase === lastElim);
  const cutPhase = lastElim != null ? div.phases[lastElim] : null;
  for (const [j, r] of cutRounds.entries()) for (const m of r.ms) for (const p of [m.a, m.b]) {
    if (!p) continue;
    const size = (cutPhase.cut || 8) / 2 ** j;
    const left = m.w === p.uid ? size / 2 : size;
    p.finish = left < 2 ? 'Champion' : left === 2 ? 'Finalist' : `Top ${left}`;
  }
  const hasInks = Object.keys(div.inks).length > players.size * 0.3;
  // Players who were paired at least once (byes and no-show losses count); sign-ups who never came don't.
  const played = [...players.values()].filter(p => p.res.length).length;
  const swissPhases = div.phases.map((p, i) => ({ ...p, i })).filter(p => !p.elim);
  // Who made the second Swiss phase (Day 2): whoever is paired in it. Until it's paired, a DLC's
  // cut of 18 match points, once every result of Day 1's last round is in (dropped players left out).
  const later = swissPhases[1];
  const day2 = new Set(later ? [...players.values()].filter(p => p.res.some(x => x.m.r.phase === later.i)) : []);
  const d1 = later && rounds.filter(r => r.phase === swissPhases[0].i);
  const d1End = d1 && d1.length >= swissPhases[0].planned ? d1[d1.length - 1].i : null;
  if (!day2.size && kind === 'dlc' && swissPhases[0]?.planned === 8 && d1End != null && settled >= d1End)
    for (const p of players.values()) if (pts(p) >= DAY2_POINTS && !p.st?.dropped) day2.add(p);
  // Points shown next to a record: Play Hub's, plus top cut wins since those standings,
  // which the record already has.
  const points = p => {
    if (newer || !p.st) return pts(p);
    return p.st.pts + 3 * p.res.filter(x => x.out === 'W' && x.m.r.ph.elim && x.m.r.i > st.round).length;
  };
  // Before the top cut is paired: who would be in it. Its round can be on Play Hub before its pairings.
  const cutPaired = cutRounds.some(r => r.ms.length);
  const projected = () => ranked.filter(p => p.st && !p.st.dropped).slice(0, cutPhase.cut || 8);
  return { div, points, cutPaired, projected, players, get, rounds, matches, ranked, pairOrder, st, newer, settled, live, recThrough, cutRounds, cutPhase, hasInks, played, swissPhases, day2, seeds: div.seeds || {} };
}

function bracketOrder(n) {
  let o = [1, 2];
  while (o.length < n) { const k = o.length * 2; o = o.flatMap(s => [s, k + 1 - s]); }
  return o;
}
// The bracket, from the first top cut round to the final: slots[round][match] = { m, ps: [top, bottom] }.
// Winners fill the next round before Play Hub pairs it.
function bracket(m) {
  const size = m.cutPhase.cut || 8, rs = m.cutRounds;
  const nRounds = Math.round(Math.log2(size));
  const order = bracketOrder(size);
  const pos = p => { const s = p && m.seeds[p.uid]; return s ? order.indexOf(s) : 1e9; };
  const slots = [];
  // First round: each match goes where its better seed sits in the bracket.
  const r0 = Array(size / 2).fill(null);
  const placed = [...rs[0].ms].sort((x, y) => Math.min(pos(x.a), pos(x.b)) - Math.min(pos(y.a), pos(y.b)));
  for (const x of placed) {
    const at = Math.floor(Math.min(pos(x.a), pos(x.b)) / 2);
    const i = at < r0.length && !r0[at] ? at : r0.indexOf(null);
    if (i >= 0) r0[i] = { m: x, ps: [x.a, x.b].sort((p, q) => pos(p) - pos(q)) };
  }
  slots.push(r0.map(s => s || { m: null, ps: [null, null] }));
  const winner = s => s.m && s.m.w ? (s.ps.find(p => p && p.uid === s.m.w) || null) : null;
  for (let j = 1; j < nRounds; j++) {
    const prev = slots[j - 1], cur = [];
    for (let i = 0; i < prev.length / 2; i++) {
      const want = [winner(prev[2 * i]), winner(prev[2 * i + 1])];
      const x = (rs[j]?.ms || []).find(y => want.some(p => p && (y.a === p || y.b === p)));
      cur.push({ m: x || null, ps: x ? [x.a, x.b].sort((p, q) => (p === want[0] || q === want[1] ? -1 : 1)) : want });
    }
    slots.push(cur);
  }
  return { slots, winner };
}
