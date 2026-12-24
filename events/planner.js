// Ticket planner: its own page (<slug>-tickets.html) for an event with side
// events (events/side/<slug>.toml). build.py inlines this file and the
// side-event data into planner.html, which calls window.Planner.
//
// A plan is a list of items (side events, main events, on-demand runs and
// custom blocks) with a win rate. Each item counts in both scenarios ("I make
// Day 2" / "I don't") or in only one, so a player can plan backups for the day
// a main event would otherwise take. Plans live in the URL (#s=…; old #tab=plan links redirect) and
// in localStorage (a link that differs from your saved plan opens next to it, unsaved, until you choose to
// replace yours), and export to Google Sheets as rows with live formulas.
(() => {
const SIDE = JSON.parse(document.getElementById('side-data').textContent);
const SLUG = SIDE.slug;
const EV = Object.assign(Object.create(null), Object.fromEntries(SIDE.side.map(e => [e.id, e])));
const DAYS = ['fri', 'sat', 'sun'];
const DAY_LABEL = Object.fromEntries(DAYS.map(d => [d, new Date(SIDE.dates[d] + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })]));
const DAY_SHORT = { fri: 'Fri', sat: 'Sat', sun: 'Sun', od: 'On demand' };
const BADGES = SIDE.badge || [];
const T0 = 8 * 60, T1 = 23 * 60;  // timeline range, minutes after midnight

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t2m = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const m2t = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m % 60)).padStart(2, '0')}`;
const clock = m => { const h = Math.floor(m / 60) % 24, mm = Math.round(m % 60); return `${h % 12 || 12}${mm ? ':' + String(mm).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`; };
const n0 = x => Math.round(x).toLocaleString();
const money = x => '$' + (Math.round(x * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: x % 1 ? 2 : 0, maximumFractionDigits: 2 });
const hrs = h => { const m = Math.round(h * 60); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}`; };

// ---- state ------------------------------------------------------------------
const blank = () => ({ p: 50, sc: 'n', badge: BADGES[0]?.id || '', items: [], cart: [] });
const WALL = SIDE.prize || [];
const PRIZE = Object.assign(Object.create(null), Object.fromEntries(WALL.map(x => [x.id, x])));
let st = blank();

// Share code: base64url of a compact JSON array. Items are arrays with
// trailing defaults dropped, so a typical weekend is a couple hundred chars.
function encode(s) {
  const items = s.items.map(it => {
    const a = [it.id, it.w ?? '', it.when || 'a', it.day || '', it.t || '', it.n || 1, it.pl ?? -1];
    if (it.id === 'c') a.push(it.name || '', it.hours || 0, it.cost || 0, it.tix || 0);
    else a.push(it.m || '');  // minutes per run, for events with paces
    const dflt = [null, '', 'a', '', '', 1, -1, ''];
    if (it.id !== 'c') while (a.length > 1 && a[a.length - 1] === dflt[a.length - 1]) a.pop();
    return a;
  });
  const cart = s.cart.map(c => c.id === 'c' ? ['c', c.q, c.name || '', c.tix || 0] : [c.id, c.q]);
  const json = JSON.stringify([1, s.p, s.sc, s.badge, items, ...(cart.length ? [cart] : [])]);
  return btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decode(code) {
  try {
    const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    const [v, p, sc, badge, items, cart = []] = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
    if (v !== 1) return null;
    const r = {
      p: Math.max(0, Math.min(100, +p || 0)), sc: sc === 'y' ? 'y' : 'n', badge: BADGES.some(b => b.id === badge) ? badge : '',
      items: items.filter(a => a[0] === 'c' || EV[a[0]]).map(a => ({
        id: a[0], w: a[1] === '' || a[1] == null ? null : +a[1], when: ['a', 'y', 'n'].includes(a[2]) ? a[2] : 'a',
        day: DAYS.includes(a[3]) ? a[3] : '', t: /^\d\d:\d\d$/.test(a[4]) ? a[4] : '', n: Math.max(1, +a[5] || 1), pl: a[6] == null ? -1 : +a[6],
        ...(a[0] === 'c' ? { name: String(a[7] || 'Custom'), hours: +a[8] || 0, cost: +a[9] || 0, tix: +a[10] || 0 } : { m: +a[7] || null }),
      })),
      cart: cart.filter(c => c[0] === 'c' || PRIZE[c[0]]).map(c => ({ id: c[0], q: Math.max(1, +c[1] || 1),
        ...(c[0] === 'c' ? { name: String(c[2] || 'Other item'), tix: +c[3] || 0 } : {}) })),
    };
    // At most one main event (older links could hold two): keep the first.
    const firstMain = r.items.find(it => EV[it.id]?.kind === 'main');
    r.items = r.items.filter(it => EV[it.id]?.kind !== 'main' || it === firstMain);
    return r;
  } catch { return null; }
}
const KEY = `planner:${SLUG}`;
let mine = null;  // your own plan's code while a different one from a link is open: that one isn't saved over yours
const save = () => { if (!mine) try { localStorage.setItem(KEY, encode(st)); } catch {} };
// This browser's saved plan as a code, unless there's none or it's still the empty starting plan.
function savedCode() {
  let s = null;
  try { s = decode(localStorage.getItem(KEY) || ''); } catch {}
  if (!s) return null;
  const now = st;
  st = blank(); setBadge(st.badge);
  const start = encode(st);
  st = now;
  return encode(s) === start ? null : encode(s);
}
let lastCode = '';
function fromHash(code) {
  if (!code || code === lastCode) return;
  const s = decode(code); if (!s) return;
  const own = savedCode();
  st = s; lastCode = code;
  mine = own && own !== encode(s) ? own : null;
  save();
}

// ---- maths ------------------------------------------------------------------
const perPlayer = e => e.cost / (e.team || 1);
const hasPay = e => !!(e.part || e.win || e.loss);
// Expected wins, losses and rounds played at win rate q, or for a set record.
function record(e, q, w) {
  const R = e.rounds || 1;
  if (!e.win && !e.loss) return { W: 0, L: 0, played: R };
  if (e.elim) {
    if (w != null) return { W: w, L: w < R ? 1 : 0, played: Math.min(R, w + 1) };
    let W = 0, played = 0;
    for (let i = 1; i <= R; i++) { W += q ** i; played += q ** (i - 1); }
    return { W, L: 1 - q ** R, played };
  }
  if (w != null) return { W: w, L: R - w, played: R };
  return { W: R * q, L: R * (1 - q), played: R };
}
function runOf(e, q, w, m) {
  const r = record(e, q, w);
  const tix = (e.part || 0) + r.W * (e.win || 0) + r.L * (e.loss || 0);
  const setup = e.setup || 0;
  const base = m ? m / 60 : e.hours;  // a chosen pace (minutes per run) replaces the listed length
  const hours = e.elim ? setup + (base - setup) * r.played / (e.rounds || 1) : base;
  return { ...r, tix, hours };
}
const advancing = it => !!EV[it.id]?.day2;
const scenarioMatters = () => st.items.some(advancing);
const active = (it, sc) => !scenarioMatters() || advancing(it) || it.when === 'a' || it.when === sc;

// One main event (or youth division) at most, and it must suit the badge:
// a Competitor badge enters ME1 or ME2, a Youth badge a youth division, an
// Attendee badge none. Badges list theirs in `mains`.
const isMain = id => EV[id]?.kind === 'main';
const badgeOf = () => BADGES.find(b => b.id === st.badge);
const mainItem = () => st.items.find(it => isMain(it.id));
function setMain(id) {
  const old = mainItem(), i = old ? st.items.indexOf(old) : -1;
  st.items = st.items.filter(it => !isMain(it.id));
  if (id) st.items.splice(Math.max(0, i), 0, { id, w: null, when: 'a', day: '', t: '', n: 1, pl: -1, m: null });
  if (!st.items.some(advancing)) st.sc = 'n';
}
function setBadge(b) {
  st.badge = b;
  const mains = badgeOf()?.mains;
  if (!mains) return;  // "Not counted": any one main event
  const cur = mainItem();
  if (!cur || !mains.includes(cur.id)) setMain(mains[0] || null);
}

// One item in one scenario: cost, tix (expected, floor, ceiling), hours and blocks.
function calc(it, sc) {
  const q = st.p / 100;
  if (it.id === 'c') {
    const start = t2m(it.t || '12:00');
    return { name: it.name || 'Custom', cost: +it.cost || 0, tix: +it.tix || 0, lo: +it.tix || 0, hi: +it.tix || 0, hours: +it.hours || 0, packs: 0,
      blocks: [{ day: it.day || 'sat', s: start, e: start + (+it.hours || 0) * 60, label: it.name || 'Custom' }], extra: [] };
  }
  const e = EV[it.id], n = e.day === 'od' ? Math.max(1, it.n || 1) : 1;
  const run = runOf(e, q, it.w, it.m), lo = runOf(e, 0, null, it.m), hi = runOf(e, 1, null, it.m);
  const out = { name: e.name, e, cost: perPlayer(e) * n, tix: run.tix * n, lo: lo.tix * n, hi: hi.tix * n, hours: run.hours * n, packs: (e.packs || 0) * n, blocks: [], extra: [] };
  const day = e.day === 'od' ? (it.day || 'sat') : e.day;
  const start = t2m(e.day === 'od' ? (it.t || odHours(e, day)[0]) : e.time);
  out.blocks.push({ day, s: start, e: start + run.hours * n * 60, label: e.name + (n > 1 ? ` ×${n}` : '') });
  if (e.day2 && sc === 'y') {
    const s2 = t2m(e.day2.time);
    out.blocks.push({ day: e.day2.day, s: s2, e: s2 + e.day2.hours * 60, label: `${e.name}: ${e.day2.label || 'Day 2'}`, d2: true });
    out.hours += e.day2.hours;
    const bonus = (e.day2_tix || 0) + (e.place && it.pl >= 0 && e.place[it.pl] ? e.place[it.pl][1] : 0);
    out.tix += bonus; out.lo += bonus; out.hi += bonus;
    if (e.day2_tix) out.extra.push(`+${n0(e.day2_tix)} for ${e.day2.label || 'Day 2'}`);
    if (e.place && it.pl >= 0 && e.place[it.pl]) out.extra.push(`+${n0(e.place[it.pl][1])} for ${e.place[it.pl][0]}`);
  }
  return out;
}
const odHours = (e, day) => ((SIDE.on_demand || {})[e.window || 'quick'] || {})[day] || ['10:00', '17:00'];

function plan(sc) {
  const rows = st.items.map((it, i) => ({ it, i, on: active(it, sc), ...calc(it, sc) }));
  const on = rows.filter(r => r.on);
  const badge = BADGES.find(b => b.id === st.badge);
  // Overlaps between this scenario's blocks.
  const blocks = on.flatMap(r => r.blocks.map(b => ({ ...b, r })));
  for (const r of rows) r.clash = [];
  for (let a = 0; a < blocks.length; a++) for (let b = a + 1; b < blocks.length; b++) {
    const x = blocks[a], y = blocks[b];
    if (x.r !== y.r && x.day === y.day && x.s < y.e && y.s < x.e) { x.r.clash.push(y.label); y.r.clash.push(x.label); }
  }
  for (const r of on) {
    const e = r.e;
    if (e?.day === 'od') {
      const [o, c] = odHours(e, r.blocks[0].day).map(t2m);
      if (r.blocks[0].s < o || r.blocks[0].e > c) r.outside = `On Demand for this event runs ${clock(o)}–${clock(c)} on ${DAY_SHORT[r.blocks[0].day]}`;
    }
  }
  const sum = k => on.reduce((a, r) => a + r[k], 0);
  const tot = { cost: sum('cost') + (badge?.cost || 0), tix: sum('tix') + (badge?.tix || 0), lo: sum('lo') + (badge?.tix || 0),
    hi: sum('hi') + (badge?.tix || 0), hours: sum('hours'), packs: sum('packs'), n: on.length };
  return { rows, on, blocks, tot, badge };
}

(() => {  // first load: the URL wins, then this browser's last plan
  const h = new URLSearchParams(location.hash.slice(1)).get('s');
  if (h) { fromHash(h); if (lastCode) return; }  // a link cut short falls back to the saved plan
  try { const s = decode(localStorage.getItem(KEY) || ''); if (s) return void (st = s); } catch {}
  setBadge(st.badge);  // a new plan starts with the default badge's main event
})();

// ---- views ------------------------------------------------------------------
const recLabel = (e, w) => {
  const R = e.rounds || 1;
  if (e.elim) return w >= R ? `${R}-0 (win it all)` : `${w}-1 (out in round ${w + 1})`;
  return `${w}-${R - w}`;
};
function recordSelect(it, e, i) {
  if (!e || !(e.win || e.loss)) return '';
  const R = e.rounds || 1;
  const opts = [`<option value="">Expected at ${st.p}%</option>`];
  for (let w = 0; w <= R; w++) opts.push(`<option value="${w}"${it.w === w ? ' selected' : ''}>${recLabel(e, w)}</option>`);
  return `<label class="pl-f">Record <select data-pk="w" data-i="${i}">${opts.join('')}</select></label>`;
}
function whenSelect(it, i) {
  if (!scenarioMatters() || advancing(it)) return '';
  const o = [['a', 'Both scenarios'], ['y', 'Only if I advance'], ['n', 'Only if I don\'t advance']];
  return `<label class="pl-f">Counts <select data-pk="when" data-i="${i}">${o.map(([v, l]) => `<option value="${v}"${it.when === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
}
const daySelect = (it, i, withOd) => `<select data-pk="day" data-i="${i}">${DAYS.map(d => `<option value="${d}"${(it.day || 'sat') === d ? ' selected' : ''}>${DAY_SHORT[d]}</option>`).join('')}</select>`;

function rowHTML(r) {
  const { it, i, e } = r;
  const b = r.blocks[0];
  const when = `${DAY_SHORT[b.day]} ${clock(b.s)}–${clock(b.e)}`;
  const tags = [];
  if (e?.kind === 'main') tags.push('<span class="pl-tag main">Main</span>');
  if (e?.day === 'od') tags.push('<span class="pl-tag od">On demand</span>');
  if (e?.team) tags.push(`<span class="pl-tag">Team of ${e.team}</span>`);
  if (it.id === 'c') tags.push('<span class="pl-tag">Custom</span>');
  if (scenarioMatters() && !advancing(it) && it.when !== 'a') tags.push(`<span class="pl-tag sc">${it.when === 'y' ? 'If I advance' : 'Backup'}</span>`);
  const ctrls = [];
  if (it.id === 'c') {
    ctrls.push(`<label class="pl-f pl-grow">Name <input data-pk="name" data-i="${i}" value="${esc(it.name)}"></label>`,
      `<label class="pl-f">Day ${daySelect(it, i)}</label>`,
      `<label class="pl-f">Start <input type="time" data-pk="t" data-i="${i}" value="${esc(it.t || '12:00')}"></label>`,
      `<label class="pl-f">Hours <input type="number" min="0" step="0.25" data-pk="hours" data-i="${i}" value="${+it.hours || 0}"></label>`,
      `<label class="pl-f">Cost $ <input type="number" min="0" step="1" data-pk="cost" data-i="${i}" value="${+it.cost || 0}"></label>`,
      `<label class="pl-f">Prize Tix <input type="number" step="100" data-pk="tix" data-i="${i}" value="${+it.tix || 0}"></label>`);
  } else {
    if (e.day === 'od') {
      const [o] = odHours(e, it.day || 'sat');
      ctrls.push(`<label class="pl-f">Day ${daySelect(it, i)}</label>`,
        `<label class="pl-f">Start <input type="time" step="900" data-pk="t" data-i="${i}" value="${esc(it.t || o)}"></label>`,
        `<label class="pl-f">Runs <input type="number" min="1" max="30" data-pk="n" data-i="${i}" value="${it.n || 1}"></label>`);
      if (e.paces) ctrls.push(`<label class="pl-f">Pace <select data-pk="m" data-i="${i}">${e.paces.map(([l, m]) => `<option value="${m}"${(it.m || e.hours * 60) === m ? ' selected' : ''}>${esc(l)} (${hrs(m / 60)})</option>`).join('')}</select></label>`);
    }
    ctrls.push(recordSelect(it, e, i));
    if (e.place && st.sc === 'y') ctrls.push(`<label class="pl-f">Top 8 finish <select data-pk="pl" data-i="${i}"><option value="-1">Not counted</option>${e.place.map(([l, t], k) => `<option value="${k}"${it.pl === k ? ' selected' : ''}>${esc(l)} (+${n0(t)})</option>`).join('')}</select></label>`);
  }
  ctrls.push(whenSelect(it, i));
  const notes = [...(e?.prizes || []), ...r.extra];
  const warn = [r.clash.length ? `Overlaps ${[...new Set(r.clash)].map(esc).join(', ')}` : '', r.outside ? esc(r.outside) : ''].filter(Boolean);
  const hub = e && 'playhub' in e ? (e.playhub ? `<a href="${esc(e.playhub)}" target="_blank" rel="noopener">Play Hub ↗</a>` : '<span class="pl-muted">Play Hub link coming</span>') : '';
  return `<div class="pl-row${r.on ? '' : ' off'}${warn.length && r.on ? ' warn' : ''}">
    <div class="pl-head">
      <div class="pl-name"><b>${esc(r.name)}</b> ${tags.join(' ')}<div class="pl-when">${when}${r.blocks[1] ? ` · ${esc(r.blocks[1].label.split(': ').pop())} ${DAY_SHORT[r.blocks[1].day]} ${clock(r.blocks[1].s)}` : ''}${hub ? ' · ' + hub : ''}</div></div>
      <div class="pl-nums"><span><small>Cost</small>${money(r.cost)}</span><span><small>Prize Tix</small>${n0(r.tix)}</span>
        <span><small>Tix/$</small>${r.cost ? n0(r.tix / r.cost) : '–'}</span><span><small>Tix/hr</small>${r.hours && r.tix ? n0(r.tix / r.hours) : '–'}</span></div>
      <button class="pl-x" data-pa="rm" data-i="${i}" aria-label="Remove ${esc(r.name)}">×</button>
    </div>
    <div class="pl-ctrls">${ctrls.join('')}</div>
    ${notes.length ? `<div class="pl-note">${notes.map(esc).join(' · ')}</div>` : ''}
    ${r.on && warn.length ? `<div class="pl-warn">⚠ ${warn.join(' · ')}</div>` : ''}
    ${!r.on ? `<div class="pl-note">Not in this scenario.</div>` : ''}
  </div>`;
}

function timeline(P) {
  const pct = m => ((Math.max(T0, Math.min(T1, m)) - T0) / (T1 - T0) * 100).toFixed(2);
  const ticks = []; for (let h = T0 / 60; h <= T1 / 60; h += 2) ticks.push(`<span style="left:${pct(h * 60)}%">${clock(h * 60).replace(':00', '')}</span>`);
  const rows = DAYS.map(d => {
    const bs = P.blocks.filter(b => b.day === d).sort((a, b) => a.s - b.s);
    const lanes = [];
    for (const b of bs) { let l = lanes.findIndex(end => end <= b.s); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = b.e; b.lane = l; }
    const nl = Math.max(1, lanes.length);
    const q = SIDE.on_demand?.quick?.[d];
    const od = q ? `<div class="pl-odband" style="left:${pct(t2m(q[0]))}%;width:${pct(t2m(q[1])) - pct(t2m(q[0]))}%" title="On Demand hours (Pack Rush, Coconut)"></div>` : '';
    return `<div class="pl-day"><div class="pl-dl">${esc(DAY_LABEL[d])}</div><div class="pl-track" style="height:${nl * 30 + 6}px">${od}${bs.map(b => {
      const k = b.r.e?.kind === 'main' ? 'main' : b.r.e?.day === 'od' ? 'od' : b.r.it.id === 'c' ? 'custom' : /Limited/.test(b.r.e?.format) ? 'lim' : 'con';
      return `<div class="pl-blk ${k}${b.r.clash.length ? ' clash' : ''}" style="left:${pct(b.s)}%;width:calc(${pct(b.e) - pct(b.s)}% - 2px);top:${b.lane * 30 + 3}px" title="${esc(b.label)} · ${clock(b.s)}–${clock(b.e)}">${esc(b.label)}</div>`;
    }).join('')}</div></div>`;
  }).join('');
  return `<div class="card pl-tl"><div class="pl-scroll"><div class="pl-tlin"><div class="pl-ticks">${ticks.join('')}</div>${rows}</div></div>
    <p class="note" style="margin:8px 12px 10px">Shaded: On Demand hours. Red outline: overlapping events. Lengths are expected times; single-elimination events end early when you lose.</p></div>`;
}

function stat(l, v, s) { return `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div>${s ? `<div class="pl-muted" style="font-size:.75rem">${s}</div>` : ''}</div>`; }
function summary(P) {
  const t = P.tot;
  return `<div class="stats pl-stats">
    ${stat('Prize Tix', n0(t.tix), `floor ${n0(t.lo)} · max ${n0(t.hi)}`)}
    ${stat('Cost', money(t.cost), P.badge ? `incl. ${esc(P.badge.name.toLowerCase())}` : '')}
    ${stat('Tix per $', t.cost ? n0(t.tix / t.cost) : '–')}
    ${stat('Hours playing', hrs(t.hours), t.hours ? `${n0(t.tix / t.hours)} tix/hr` : '')}
    ${stat('Packs opened', n0(t.packs), 'in event entries')}
    ${st.cart.length ? stat('After prize cart', n0(t.tix - cartTotal()), `${n0(cartTotal())} tix in the cart`) : stat('Prize wall', `≈ ${n0(t.tix / 600)} packs`, 'at 600 tix a Hyperia City pack')}
  </div>`;
}

// The event browser: every event with its value at the current win rate.
const ui = { day: 'all', fmt: 'all', sort: 'time', fits: false, open: true, share: false, shareName: '', shareTix: true };
function browser(P) {
  const q = st.p / 100;
  const busy = P.blocks;
  let list = SIDE.side.flatMap(e => (e.paces || [[null, null]]).map(([pl, m]) => ({ e, pl, m: m === e.hours * 60 ? null : m }))).map(({ e, pl, m }) => {
    const run = runOf(e, q, null, m), lo = runOf(e, 0, null, m), hi = runOf(e, 1, null, m);
    const day = e.day, s = e.day === 'od' ? null : t2m(e.time), end = s == null ? null : s + run.hours * 60;
    const fits = s == null || !busy.some(b => b.day === day && b.s < end && s < b.e);
    const cost = perPlayer(e);
    return { e, pl, m, run, lo, hi, cost, s, end, fits, tpd: cost ? run.tix / cost : 0, tph: run.hours ? run.tix / run.hours : 0 };
  });
  const added = new Set(st.items.map(it => it.id));
  list = list.filter(x => (ui.day === 'all' || (ui.day === 'main' ? x.e.kind === 'main' : x.e.day === ui.day && x.e.kind !== 'main'))
    && (ui.fmt === 'all' || (ui.fmt === 'team' ? x.e.team : (x.e.format || '').includes(ui.fmt)))
    && (!ui.fits || x.fits));
  const order = { time: (a, b) => (DAYS.concat('od').indexOf(a.e.day) - DAYS.concat('od').indexOf(b.e.day)) || (a.s ?? 0) - (b.s ?? 0),
    tpd: (a, b) => b.tpd - a.tpd, tph: (a, b) => b.tph - a.tph, tix: (a, b) => b.run.tix - a.run.tix, cost: (a, b) => a.cost - b.cost };
  list.sort(order[ui.sort] || order.time);
  const sel = (k, opts) => `<select data-pu="${k}">${opts.map(([v, l]) => `<option value="${v}"${ui[k] === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
  const rows = list.map(x => {
    const e = x.e, pay = [e.part ? `${n0(e.part)} to play` : '', e.win ? `${n0(e.win)}/win` : '', e.loss ? `${n0(e.loss)}/loss` : '', e.day2_tix ? `${n0(e.day2_tix)} for Day 2` : ''].filter(Boolean).join(' · ') || '—';
    const when = e.day === 'od' ? 'On demand' : `${DAY_SHORT[e.day]} ${clock(x.s)}`;
    return `<tr class="${x.fits ? '' : 'pl-busy'}">
      <td>${when}${e.day !== 'od' ? `<br><small class="pl-muted">to ~${clock(x.end)}</small>` : ''}</td>
      <td class="pl-wrap"><b>${esc(e.name)}</b>${x.pl ? ` <span class="pl-tag od">${esc(x.pl)}, ${hrs(x.run.hours)}</span>` : ''}<br><small class="pl-muted">${esc([e.format, e.rounds ? `${e.rounds} ${e.elim ? 'single-elim ' : ''}rd${e.rounds > 1 ? 's' : ''}${e.bo ? ' Bo' + e.bo : ''}` : '', e.team ? `team of ${e.team}` : '', e.packs ? `${e.packs} packs` : ''].filter(Boolean).join(' · '))}</small></td>
      <td class="num">${e.kind === 'main' ? '<small class="pl-muted">badge</small>' : money(x.cost)}${e.team ? `<br><small class="pl-muted">${money(e.cost)}/team</small>` : ''}</td>
      <td class="pl-wrap"><small>${pay}</small></td>
      <td class="num">${n0(x.run.tix)}<br><small class="pl-muted">${n0(x.lo.tix)}–${n0(x.hi.tix)}</small></td>
      <td class="num">${x.cost ? n0(x.tpd) : '–'}</td>
      <td class="num">${x.tph ? n0(x.tph) : '–'}</td>
      <td><button class="pl-add" data-pa="add" data-id="${e.id}"${x.m ? ` data-m="${x.m}"` : ''}>${added.has(e.id) && e.day !== 'od' ? 'Added' : isMain(e.id) && mainItem() ? 'Switch' : '+ Add'}</button></td></tr>`;
  }).join('');
  return `<div class="pl-filters">
      <label class="pl-f">Day ${sel('day', [['all', 'All'], ['main', 'Main events'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday'], ['od', 'On demand']])}</label>
      <label class="pl-f">Format ${sel('fmt', [['all', 'All'], ['Constructed', 'Constructed'], ['Limited', 'Limited'], ['team', 'Team'], ['Coconut', 'Coconut']])}</label>
      <label class="pl-f">Sort ${sel('sort', [['time', 'Start time'], ['tpd', 'Tix per $'], ['tph', 'Tix per hour'], ['tix', 'Most tix'], ['cost', 'Cheapest']])}</label>
      <label class="pl-chk"><input type="checkbox" data-pu="fits"${ui.fits ? ' checked' : ''}> Only events that fit around my plan${scenarioMatters() ? ` (${st.sc === 'y' ? 'if I advance' : 'if I don\'t advance'})` : ''}</label>
    </div>
    <p class="note">Prize Tix are expected values at a ${st.p}% win rate, with the 0-win floor and undefeated ceiling underneath. Team entries are split per player; prizes are per player.</p>
    <div class="card scroll"><table class="pl-table"><thead><tr><th>When</th><th>Event</th><th class="num">Cost</th><th>Payout</th><th class="num">Tix</th><th class="num">Tix/$</th><th class="num">Tix/hr</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="empty">No events match.</td></tr>'}</tbody></table></div>`;
}

// ---- prize wall cart -----------------------------------------------------------
const cartLine = c => c.id === 'c' ? { name: c.name || 'Other item', tix: +c.tix || 0 } : PRIZE[c.id];
const cartTotal = () => st.cart.reduce((a, c) => a + (cartLine(c)?.tix || 0) * c.q, 0);
const stepper = (k, v, q) => `<span class="pl-step"><button data-pa="cq" ${k}="${esc(v)}" data-d="-1" aria-label="One fewer">−</button><b>${q}</b><button data-pa="cq" ${k}="${esc(v)}" data-d="1" aria-label="One more">+</button></span>`;
function wall(P) {
  const total = cartTotal(), t = P.tot;
  const qty = id => st.cart.find(c => c.id === id)?.q || 0;
  const rows = WALL.map(x => {
    const q = qty(x.id);
    return `<tr class="${q ? 'pl-incart' : ''}"><td class="pl-wrap">${esc(x.name)}</td><td class="num">${n0(x.tix)}</td>
      <td class="num">${q ? stepper('data-id', x.id, q) : `<button class="pl-add" data-pa="cq" data-id="${esc(x.id)}" data-d="1">+ Add</button>`}</td>
      <td class="num">${q ? n0(x.tix * q) : ''}</td></tr>`;
  }).join('');
  const other = st.cart.map((c, ci) => c.id !== 'c' ? '' : `<tr class="pl-incart"><td class="pl-wrap"><input data-ck="name" data-ci="${ci}" value="${esc(c.name)}" aria-label="Item name"></td>
      <td class="num"><input type="number" min="0" step="100" data-ck="tix" data-ci="${ci}" value="${+c.tix || 0}" aria-label="Prize Tix each"></td>
      <td class="num">${stepper('data-ci', ci, c.q)}</td><td class="num">${n0((+c.tix || 0) * c.q)}</td></tr>`).join('');
  const left = t.tix - total, leftLo = t.lo - total;
  const pct = t.tix ? Math.min(100, total / t.tix * 100) : (total ? 100 : 0);
  const scen = scenarioMatters() ? (st.sc === 'y' ? ' if you make Day 2' : ' if you don\'t make Day 2') : '';
  const verdict = !total ? `Add prizes to see what your ${n0(t.tix)} expected Prize Tix${scen} buy.`
    : left >= 0 ? `<b>${n0(left)}</b> tix left over at your expected haul${scen}. ${leftLo >= 0 ? `Even at the floor (${n0(t.lo)}) you can afford it all.` : `At the floor (${n0(t.lo)}) you'd be ${n0(-leftLo)} short.`}`
    : `<b class="L">${n0(-left)}</b> tix short of your expected haul${scen}${t.hi >= total ? `; a ceiling run (${n0(t.hi)}) covers it.` : ', even with every match won.'}`;
  return `<div class="card pad pl-cart">
    <div class="pl-budget"><div><small>Cart</small><b>${n0(total)}</b></div><div><small>Expected tix</small><b>${n0(t.tix)}</b></div><div><small>Floor</small><b>${n0(t.lo)}</b></div><div><small>Ceiling</small><b>${n0(t.hi)}</b></div></div>
    <div class="pl-bar"><span class="${left < 0 ? 'over' : ''}" style="width:${pct.toFixed(1)}%"></span></div>
    <p class="note" style="margin:8px 0 0">${verdict}</p></div>
  <div class="card scroll"><table class="pl-table"><thead><tr><th>Prize</th><th class="num">Prize Tix</th><th class="num">Qty</th><th class="num">Subtotal</th></tr></thead>
    <tbody>${rows}${other}</tbody></table></div>
  <div class="pl-actions"><button class="pill" data-pa="cother">+ Other item</button>${st.cart.length ? '<button class="pill" data-pa="cempty">Empty cart</button>' : ''}
    <span class="pl-muted" style="font-size:.84rem">These are the specials Pastimes lists; the wall has more. Add others by name and price.</span></div>`;
}

function mainSelect() {
  const mains = badgeOf()?.mains ?? SIDE.side.filter(e => e.kind === 'main').map(e => e.id);
  if (!mains.length) return '';
  const cur = mainItem()?.id || '';
  return `<label class="pl-f">Main event <select data-pk="main"><option value="">None</option>${mains.map(id => `<option value="${id}"${cur === id ? ' selected' : ''}>${esc(EV[id].name)}</option>`).join('')}</select></label>`;
}

function view() {
  const P = plan(st.sc), other = scenarioMatters() ? plan(st.sc === 'y' ? 'n' : 'y') : null;
  const scen = scenarioMatters() ? `<div class="pl-scen" role="group" aria-label="Scenario">
      <button class="pill" data-pa="sc" data-v="y" aria-pressed="${st.sc === 'y'}">If I make Day 2 / top cut</button>
      <button class="pill" data-pa="sc" data-v="n" aria-pressed="${st.sc === 'n'}">If I don't</button>
      <span class="pl-muted" style="font-size:.84rem">Other scenario: ${n0(other.tot.tix)} tix for ${money(other.tot.cost)}</span></div>` : '';
  const sorted = P.rows.slice().sort((a, b) => (DAYS.indexOf(a.blocks[0].day) - DAYS.indexOf(b.blocks[0].day)) || a.blocks[0].s - b.blocks[0].s);
  const code = encode(st);
  const link = `${location.origin}${location.pathname}#s=${code}`;
  return `<div class="planner">
  ${mine ? `<div class="card pad pl-visit" role="status"><p><b>This plan came from a link.</b> Your own plan is still saved in this browser, and changes you make here don't touch it.</p>
    <div class="pl-actions"><button class="pill" data-pa="mine">Back to my plan</button><button class="pill" data-pa="keep">Replace my plan with this one</button></div></div>` : ''}
  <p class="note pl-intro">Build your DLC weekend and see what it pays in Prize Tix. Add your main event, then pick backups for the day you'd lose if you don't make Day 2. Plans save in this browser; share or bookmark the link to rebuild one anywhere.</p>
  <div class="card pad pl-top">
    <label class="pl-f">Win rate <input type="range" min="0" max="100" step="5" value="${st.p}" data-pk="p" aria-label="Win rate"> <b id="pl-p">${st.p}%</b></label>
    <label class="pl-f">Badge <select data-pk="badge"><option value="">Not counted</option>${BADGES.map(b => `<option value="${b.id}"${st.badge === b.id ? ' selected' : ''}>${esc(b.name)} (${money(b.cost)}${b.tix ? `, ${n0(b.tix)} tix` : ''})</option>`).join('')}</select></label>
    ${mainSelect()}
    ${scen}
  </div>
  ${summary(P)}
  ${st.items.length ? timeline(P) : ''}
  <h3 class="pl-h">${mine ? 'Schedule' : 'My schedule'}</h3>
  ${sorted.length ? sorted.map(rowHTML).join('') : '<div class="card"><p class="empty">Nothing yet. Add events from the list below: your main event first, then side events and On Demand runs.</p></div>'}
  <div class="pl-actions">
    <button class="pill" data-pa="custom">+ Custom block</button>
    <button class="pill" data-pa="sheet">Copy for Google Sheets</button>
    <button class="pill" data-pa="csv">Download CSV</button>
    <a class="pill" href="https://sheets.new" target="_blank" rel="noopener">New Google Sheet ↗</a>
    ${st.items.length ? `<button class="pill" data-pa="share" aria-pressed="${ui.share}">Share image</button><button class="pill" data-pa="clear">Clear plan</button>` : ''}
    <span class="pl-muted" id="pl-msg" role="status"></span>
  </div>
  <div class="pl-share"><label class="pl-f pl-grow">Link to this plan <input readonly value="${esc(link)}" id="pl-link"></label><button class="pill" data-pa="copy">Copy link</button></div>
  ${st.items.length ? sharePanel() : ''}
  <h3 class="pl-h">Events</h3>
  ${browser(P)}
  ${WALL.length ? `<h3 class="pl-h">Prize wall cart</h3>
  <p class="note">Spend your planned Prize Tix. Tix are valid at this event only; trading them is allowed, buying and selling is not.</p>
  ${wall(P)}` : ''}
  <details class="card pad pl-more"><summary>Sources and assumptions</summary><ul class="note">
    <li>Side events and payouts: <a href="${esc(SIDE.source)}" target="_blank" rel="noopener">Pastimes side event schedule</a>, checked ${esc(SIDE.checked)}. Main events, badges, On Demand hours and the prize wall: <a href="${esc(SIDE.main_page)}" target="_blank" rel="noopener">Pastimes event page</a>.</li>
    <li>Lengths are the middle of Pastimes' listed duration. Main event lengths are estimates (about 80 minutes a round with breaks).</li>
    <li>Expected Prize Tix assume the same win rate every round. Single-elimination events stop at your first loss, so they pay and last less on average.</li>
    <li>Main events pay Prize Tix only for making Day 2 (10,000 and a playmat). Youth divisions pay per round; their round count depends on enrollment (6 assumed).</li>
    <li>"Make Day 2 / top cut" applies to every main event, youth division and CCQ in your plan at once.</li>
    <li>Coconut pods pay 1,200 Prize Tix to each player; Pastimes lists them as an hour, but fast pods finish sooner. Shorten a run with a custom block if yours are quicker.</li>
    <li>Schedule, prizes and On Demand availability can change, and On Demand may pause for scheduled events.</li></ul></details>
</div>`;
}

// ---- share image ----------------------------------------------------------------
// A 1080×1350 PNG of the plan (the scenario on screen), drawn on a canvas so it
// looks the same everywhere: phones share it through the share sheet, desktops
// download it. Nothing leaves the browser.
const IMG = { W: 1080, H: 1350, pad: 72, bg: '#130e20', card: '#1e1732', text: '#f3eefb', muted: '#a8a0bd', line: '#2e2645',
  gold: '#f0c35a', main: '#8d69e6', con: '#4d7bc4', lim: '#2f9a72', od: '#d9a520', custom: '#6e6685' };
const kindOf = r => r.e?.kind === 'main' ? 'main' : r.e?.day === 'od' ? 'od' : r.it.id === 'c' ? 'custom' : /Limited/.test(r.e?.format) ? 'lim' : 'con';
const shortName = s => s.replace(/^On Demand – /, '').replace(/ \(multiplayer\)$/, '');
async function shareCanvas({ name = '', tix = true } = {}) {
  await Promise.all(['700 84px Cinzel', '400 28px Inter', '600 28px Inter', '700 28px Inter'].map(f => document.fonts?.load(f).catch(() => {})));
  const { W, H, pad } = IMG, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const font = (w, px, fam = 'Inter') => { g.font = `${w} ${px}px ${fam}, -apple-system, "Segoe UI", sans-serif`; };
  const text = (s, x, y, color, align = 'left') => { g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y); };
  const fit = (s, max) => { if (g.measureText(s).width <= max) return s; while (s.length > 1 && g.measureText(s + '…').width > max) s = s.slice(0, -1); return s.trimEnd() + '…'; };
  const rr = (x, y, w, h, r, color) => { g.fillStyle = color; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  const spaced = px => { if ('letterSpacing' in g) g.letterSpacing = px; };

  // Background: deep purple with a soft glow behind the title.
  g.fillStyle = IMG.bg; g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W * .8, 40, 20, W * .8, 40, 700);
  glow.addColorStop(0, 'rgba(141,105,230,.35)'); glow.addColorStop(1, 'rgba(141,105,230,0)');
  g.fillStyle = glow; g.fillRect(0, 0, W, H);
  g.fillStyle = IMG.gold; g.fillRect(0, 0, W, 8);

  // Header
  const d0 = new Date(SIDE.dates.fri + 'T12:00:00'), d2 = new Date(SIDE.dates.sun + 'T12:00:00');
  const range = `${d0.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}–${d2.getDate()}, ${d2.getFullYear()}`;
  font(700, 24); spaced('5px'); text('DISNEY LORCANA CHALLENGE', pad, 104, IMG.gold); spaced('0px');
  font(700, 88, 'Cinzel'); text(SIDE.name || 'DLC', pad - 4, 196, IMG.text);
  font(400, 30); text([range, SIDE.location?.split(',')[0]].filter(Boolean).join(' · '), pad, 246, IMG.muted);

  const P = plan(st.sc), sm = scenarioMatters();
  font(700, 36); text(fit(name.trim() ? `${name.trim()}'s weekend` : 'My weekend plan', W - pad * 2 - (sm ? 300 : 0)), pad, 322, IMG.text);
  if (sm) {
    const lab = st.sc === 'y' ? 'If I make Day 2' : 'If I miss Day 2';
    font(700, 24); const w = g.measureText(lab).width + 40;
    rr(W - pad - w, 290, w, 46, 23, st.sc === 'y' ? IMG.main : '#3a2f57'); text(lab, W - pad - w / 2, 322, IMG.text, 'center');
  }

  // Days: a mini timeline and a list of what's on.
  const days = DAYS.map(d => ({ d, bs: P.blocks.filter(b => b.day === d).sort((a, b) => a.s - b.s) }));
  const top = 372, bottom = H - (tix ? 268 : 120), rowH = 46, head = 92, gap = 22;
  let maxRows = 8;
  const need = m => days.reduce((a, x) => a + head + Math.max(1, Math.min(x.bs.length, m)) * rowH + gap, 0);
  while (maxRows > 2 && need(maxRows) > bottom - top) maxRows--;
  // Light plans: spread the spare room between the days (up to 48px each) and center the rest.
  const spare = Math.max(0, bottom - top - need(maxRows));
  const extra = Math.min(48, spare / days.length), y0 = top + (spare - extra * days.length) / 2;
  let y = y0;
  const t0 = 8 * 60, t1 = 23 * 60, bx = pad + 230, bw = W - pad - bx;
  for (const { d, bs } of days) {
    const dd = new Date(SIDE.dates[d] + 'T12:00:00');
    font(700, 24); spaced('3px');
    text(dd.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase(), pad, y + 30, IMG.gold); spaced('0px');
    font(400, 22); text(dd.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), pad, y + 60, IMG.muted);
    // Timeline: 8 AM to 11 PM.
    rr(bx, y + 14, bw, 22, 11, IMG.card);
    font(400, 18);
    for (const h of [10, 14, 18, 22]) text(clock(h * 60).replace(':00', ''), bx + (h * 60 - t0) / (t1 - t0) * bw, y + 62, IMG.muted, 'center');
    for (const b of bs) {
      const x1 = bx + (Math.max(t0, b.s) - t0) / (t1 - t0) * bw, x2 = bx + (Math.min(t1, b.e) - t0) / (t1 - t0) * bw;
      if (x2 > x1) rr(x1, y + 14, Math.max(6, x2 - x1), 22, 8, IMG[kindOf(b.r)]);
    }
    y += head;
    if (!bs.length) { font(400, 26); text('Free day: On Demand and the prize wall', pad, y + 30, IMG.muted); y += rowH; }
    bs.slice(0, maxRows).forEach((b, k) => {
      const yy = y + k * rowH;
      rr(pad, yy + 8, 8, 30, 4, IMG[kindOf(b.r)]);
      font(600, 24); text(clock(b.s), pad + 24, yy + 32, IMG.muted);
      const tag = b.r.e?.day === 'od' ? 'On demand' : b.r.e?.kind === 'main' && !b.d2 ? 'Main event' : '';
      font(600, 28); const room = W - pad - (pad + 160) - (tag ? 170 : 0);
      text(fit(shortName(b.label), room), pad + 160, yy + 33, IMG.text);
      if (tag) { font(700, 18); spaced('2px'); text(tag.toUpperCase(), W - pad, yy + 31, IMG.muted, 'right'); spaced('0px'); }
    });
    if (bs.length > maxRows) { font(400, 22); text(`+${bs.length - maxRows} more`, pad + 160, y + maxRows * rowH + 24, IMG.muted); y += 30; }
    y += Math.max(1, Math.min(bs.length, maxRows)) * rowH + gap + extra;
    g.fillStyle = IMG.line; g.fillRect(pad, y - (gap + extra) / 2, W - pad * 2, 2);
  }

  // Totals
  if (tix) {
    const t = P.tot, sy = H - 236;
    rr(pad, sy, W - pad * 2, 132, 24, IMG.card);
    const cells = [['Expected Prize Tix', n0(t.tix)], ['Events', String(P.on.length)], ['Hours playing', hrs(t.hours)]];
    const cw = (W - pad * 2) / cells.length;
    cells.forEach(([l, v], k) => {
      const cx = pad + cw * k + 36;
      font(700, 18); spaced('2px'); text(l.toUpperCase(), cx, sy + 48, IMG.muted); spaced('0px');
      font(700, 48); text(v, cx, sy + 104, k ? IMG.text : IMG.gold);
    });
  }
  font(400, 22);
  text('Plan your weekend: ' + (location.host + location.pathname).replace(/^www\./, ''), W / 2, H - 52, IMG.muted, 'center');
  return c;
}
const shareFile = c => new Promise(res => c.toBlob(b => res(new File([b], `${SLUG}-plan.png`, { type: 'image/png' })), 'image/png'));
async function drawPreview() {
  const img = document.getElementById('pl-shareimg'); if (!img) return;
  const c = await shareCanvas({ name: ui.shareName, tix: ui.shareTix });
  if (document.getElementById('pl-shareimg') === img) img.src = c.toDataURL('image/png');
}
function sharePanel() {
  if (!ui.share) return '';
  setTimeout(drawPreview, 0);
  return `<div class="card pad pl-sharebox">
    <div class="pl-filters"><label class="pl-f pl-grow">Name or handle (optional) <input data-pu="shareName" value="${esc(ui.shareName)}" maxlength="40" placeholder="e.g. @you"></label>
      <label class="pl-chk"><input type="checkbox" data-pu="shareTix"${ui.shareTix ? ' checked' : ''}> Show Prize Tix totals</label></div>
    <img id="pl-shareimg" alt="Image of your weekend plan" width="1080" height="1350">
    <div class="pl-actions"><button class="pill" data-pa="sharego">${navigator.canShare ? 'Share…' : 'Download PNG'}</button>${navigator.canShare ? '<button class="pill" data-pa="sharedl">Download PNG</button>' : ''}
      <span class="pl-muted" style="font-size:.84rem">Shows the ${scenarioMatters() ? `"${st.sc === 'y' ? 'make Day 2' : 'miss Day 2'}" scenario` : 'plan'} as it is on screen.</span></div></div>`;
}
async function shareImage(download) {
  const f = await shareFile(await shareCanvas({ name: ui.shareName, tix: ui.shareTix }));
  if (!download && navigator.canShare?.({ files: [f] })) {
    try { await navigator.share({ files: [f], title: `${SIDE.name} plan` }); } catch {}
    return;
  }
  const url = URL.createObjectURL(f);
  const l = Object.assign(document.createElement('a'), { href: url, download: f.name });
  document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
Object.assign(window.Planner || (window.Planner = {}), { shareCanvas });

// ---- export -----------------------------------------------------------------
function sheetRows() {
  const P = plan(st.sc);
  const head = ['Day', 'Start', 'End', 'Event', 'Runs', 'Cost per run', 'Rounds', 'Wins per run', 'Losses per run', 'Participation', 'Per win', 'Per loss', 'Bonus tix', 'Prize Tix', 'Cost', 'Hours', 'Tix per $', 'Tix per hour', 'Notes'];
  const out = [head];
  const q = st.p / 100;
  const rows = P.on.slice().sort((a, b) => (DAYS.indexOf(a.blocks[0].day) - DAYS.indexOf(b.blocks[0].day)) || a.blocks[0].s - b.blocks[0].s);
  const add = (cells) => { const r = out.length + 1; out.push(cells.map(c => typeof c === 'function' ? c(r) : c)); };
  const f = { tix: r => `=E${r}*(J${r}+H${r}*K${r}+I${r}*L${r})+M${r}`, cost: r => `=E${r}*F${r}`, tpd: r => `=IF(O${r}>0,N${r}/O${r},"")`, tph: r => `=IF(P${r}>0,N${r}/P${r},"")` };
  if (P.badge) add(['', '', '', P.badge.name, 1, P.badge.cost, 0, 0, 0, P.badge.tix, 0, 0, 0, f.tix, f.cost, 0, f.tpd, '', P.badge.note || '']);
  for (const r of rows) {
    const b = r.blocks[0];
    if (r.it.id === 'c') { add([DAY_SHORT[b.day], clock(b.s), clock(b.e), plain(r.name), 1, r.cost, 0, 0, 0, r.tix, 0, 0, 0, f.tix, f.cost, r.hours, f.tpd, f.tph, 'Custom']); continue; }
    const e = r.e, n = e.day === 'od' ? Math.max(1, r.it.n || 1) : 1, run = runOf(e, q, r.it.w, r.it.m);
    const bonus = r.tix - run.tix * n;
    const rec = r.it.w != null ? `Record ${recLabel(e, r.it.w)}` :  // a bare "2-1" turns into a date
      `expected at ${st.p}%`;
    add([DAY_SHORT[b.day], clock(b.s), clock(b.e), e.name, n, +perPlayer(e).toFixed(2), e.rounds || 1, +run.W.toFixed(3), +run.L.toFixed(3), e.part || 0, e.win || 0, e.loss || 0, bonus, f.tix, f.cost, +(r.hours).toFixed(2), f.tpd, f.tph,
      [rec, ...r.extra, ...(e.prizes || [])].join('; ')]);
    for (const b2 of r.blocks.slice(1)) add([DAY_SHORT[b2.day], clock(b2.s), clock(b2.e), b2.label, 0, 0, 0, 0, 0, 0, 0, 0, 0, '', '', '', '', '', 'Hours counted on the row above']);
  }
  const last = out.length;
  add(['', '', '', `Total (${scenarioMatters() ? (st.sc === 'y' ? 'if I make Day 2' : 'if I don\'t make Day 2') + ', ' : ''}${st.p}% win rate)`, '', '', '', '', '', '', '', '', '',
    `=SUM(N2:N${last})`, `=SUM(O2:O${last})`, `=SUM(P2:P${last})`, r => `=IF(O${r}>0,N${r}/O${r},"")`, r => `=IF(P${r}>0,N${r}/P${r},"")`, `Plan: ${location.origin}${location.pathname}#s=${encode(st)}`]);
  if (st.cart.length) {
    // Prize wall cart: quantity in Runs (E), price in Participation (J), so the Prize Tix formula totals each line.
    const totalRow = out.length;
    add([]);
    add(['', '', '', 'Prize wall cart', 'Qty', '', '', '', '', 'Tix each', '', '', '', 'Tix', '', '', '', '', '']);
    const first = out.length + 1;
    for (const c of st.cart) { const x = cartLine(c); add(['', '', '', plain(x.name), c.q, '', '', '', '', x.tix, '', '', '', r => `=E${r}*J${r}`, '', '', '', '', '']); }
    const lastCart = out.length;
    add(['', '', '', 'Cart total', '', '', '', '', '', '', '', '', '', `=SUM(N${first}:N${lastCart})`]);
    add(['', '', '', 'Tix left after the cart', '', '', '', '', '', '', '', '', '', r => `=N${totalRow}-N${r - 1}`]);
  }
  return out;
}
// Text someone typed (it can come from a shared link): never a formula in their spreadsheet.
const plain = s => /^[=+\-@]/.test(s.trim()) ? "'" + s : s;
const tsv = rows => rows.map(r => r.map(c => String(c).replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n');
const csv = rows => rows.map(r => r.map(c => { const s = String(c); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); say(msg); }
  catch { say('Couldn\'t copy automatically. Select the text and copy it.'); }
}
const say = m => { const el = document.getElementById('pl-msg'); if (el) { el.textContent = m; clearTimeout(say.t); say.t = setTimeout(() => { el.textContent = ''; }, 6000); } };

// ---- events -----------------------------------------------------------------
const changed = () => { save(); lastCode = encode(st); Planner.onChange?.(); };
function addEvent(id, m) {
  const e = EV[id];
  if (isMain(id)) {
    const had = mainItem();
    if (!badgeOf()?.mains || !badgeOf().mains.includes(id)) { const b = BADGES.find(b => b.mains?.includes(id)); if (b) st.badge = b.id; }
    setMain(id); changed();
    return say(`${had && had.id !== id ? `Switched from ${EV[had.id].name} to` : 'Added'} ${e.name}${badgeOf() ? ` (${badgeOf().name.toLowerCase()})` : ''}.`);
  }
  if (e.day !== 'od' && st.items.some(it => it.id === id)) return say(`${e.name} is already in your plan.`);
  const it = { id, w: null, when: 'a', day: '', t: '', n: 1, pl: -1, m: m || null };
  if (e.day === 'od') {
    // The first day it would fit, starting from Friday, at that day's opening.
    const P = plan(st.sc);
    it.day = DAYS.find(d => !P.blocks.some(b => b.day === d && b.s < 17 * 60 && b.e > 12 * 60)) || 'sat';
    it.t = odHours(e, it.day)[0];
  }
  if (st.items.some(advancing) && !e.day2) {
    // Anything during a Day 2 is a backup for not advancing.
    const day = e.day === 'od' ? it.day : e.day, s = t2m(e.day === 'od' ? it.t : e.time), end = s + (it.m || e.hours * 60);
    const d2 = plan('y').blocks.filter(b => b.d2);
    if (d2.some(b => b.day === day && b.s < end && s < b.e)) it.when = 'n';
  }
  st.items.push(it);
  if (e.day2 && st.items.filter(advancing).length === 1) st.sc = 'n';
  changed();
  say(`Added ${e.name}${it.when === 'n' ? ' as a backup if you don\'t advance' : ''}.`);
}
document.addEventListener('click', ev => {
  const t = ev.target.closest('.planner [data-pa]');
  if (!t) return;
  const a = t.dataset.pa, i = +t.dataset.i;
  if (a === 'share') { ui.share = !ui.share; return Planner.onChange?.(); }
  if (a === 'sharego' || a === 'sharedl') return shareImage(a === 'sharedl');
  if (a === 'add') return addEvent(t.dataset.id, +t.dataset.m || null);
  if (a === 'rm') { st.items.splice(i, 1); return changed(); }
  if (a === 'sc') { st.sc = t.dataset.v; return changed(); }
  if (a === 'custom') { st.items.push({ id: 'c', name: 'Custom', day: 'sat', t: '12:00', hours: 1, cost: 0, tix: 0, when: 'a', n: 1, pl: -1, w: null }); return changed(); }
  if (a === 'cq') {
    const d = +t.dataset.d, c = t.dataset.ci != null ? st.cart[+t.dataset.ci] : st.cart.find(x => x.id === t.dataset.id);
    if (c) { c.q += d; if (c.q <= 0) st.cart.splice(st.cart.indexOf(c), 1); }
    else if (d > 0 && PRIZE[t.dataset.id]) st.cart.push({ id: t.dataset.id, q: 1 });
    return changed();
  }
  if (a === 'cother') { st.cart.push({ id: 'c', name: 'Other item', tix: 1000, q: 1 }); return changed(); }
  if (a === 'cempty') { st.cart = []; return changed(); }
  if (a === 'clear') { if (confirm('Clear this plan? Your prize cart stays.')) { st = { ...blank(), badge: st.badge, p: st.p, cart: st.cart }; changed(); } return; }
  if (a === 'mine') { const s = decode(mine); mine = null; if (s) st = s; changed(); return say('This is your own plan again.'); }
  if (a === 'keep') { if (confirm('Replace your own plan with this one?')) { mine = null; changed(); say('This is your plan now.'); } return; }
  if (a === 'copy') return copy(document.getElementById('pl-link').value, 'Link copied.');
  if (a === 'sheet') return copy(tsv(sheetRows()), 'Copied. Paste into cell A1 of a Google Sheet; totals and ratios are live formulas.');
  if (a === 'csv') {
    const url = URL.createObjectURL(new Blob([csv(sheetRows())], { type: 'text/csv' }));
    const l = Object.assign(document.createElement('a'), { href: url, download: `${SLUG}-plan.csv` });
    document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
});
document.addEventListener('input', ev => {
  const t = ev.target;
  if (t.closest?.('.planner') && t.dataset.pk === 'p') { const b = document.getElementById('pl-p'); if (b) b.textContent = t.value + '%'; }
});
document.addEventListener('change', ev => {
  const t = ev.target;
  if (!t.closest?.('.planner')) return;
  if (t.dataset.pu) {
    ui[t.dataset.pu] = t.type === 'checkbox' ? t.checked : t.value;
    return t.dataset.pu.startsWith('share') ? drawPreview() : Planner.onChange?.();
  }
  if (t.dataset.ck) {
    const c = st.cart[+t.dataset.ci]; if (!c) return;
    c[t.dataset.ck] = t.dataset.ck === 'tix' ? Math.max(0, +t.value || 0) : t.value;
    return changed();
  }
  const k = t.dataset.pk; if (!k) return;
  if (k === 'p') st.p = +t.value;
  else if (k === 'badge') setBadge(t.value);
  else if (k === 'main') setMain(t.value || null);
  else {
    const it = st.items[+t.dataset.i]; if (!it) return;
    const v = t.value;
    if (k === 'w') it.w = v === '' ? null : +v;
    else if (k === 'm') it.m = +v === EV[it.id].hours * 60 ? null : +v || null;
    else if (k === 'pl' || k === 'n' || k === 'hours' || k === 'cost' || k === 'tix') it[k] = k === 'n' ? Math.max(1, +v || 1) : +v || 0;
    else it[k] = v;
  }
  changed();
});

const Planner = Object.assign(window.Planner, { view, fromHash, code: () => encode(st), onChange: null });
document.head.append(Object.assign(document.createElement('style'), { textContent: `
.planner .pl-top { display: flex; flex-wrap: wrap; gap: 10px 22px; align-items: center; }
.planner .pl-f { display: inline-flex; align-items: center; gap: 6px; font-size: .84rem; color: var(--muted); font-weight: 600; }
.planner .pl-f select, .planner .pl-f input:not([type=range]) { font: inherit; font-weight: 500; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; max-width: 100%; }
.planner .pl-f input[type=number] { width: 84px; }
.planner .pl-grow { flex: 1 1 220px; } .planner .pl-grow input { flex: 1; min-width: 0; }
.planner .pl-chk { font-size: .84rem; display: inline-flex; gap: 6px; align-items: center; }
.planner .pl-visit { border-color: var(--accent); margin-bottom: 12px; } .planner .pl-visit p { margin: 0; } .planner .pl-visit .pl-actions { margin-bottom: 0; }
.planner .pl-scen { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.planner .pl-h { font-size: .8rem; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 22px 0 8px; }
.planner .pl-muted { color: var(--muted); }
.planner .pl-row { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 10px 12px; margin: 0 0 8px; box-shadow: var(--shadow); }
.planner .pl-row.off { opacity: .55; }
.planner .pl-row.warn { border-color: var(--loss); }
.planner .pl-head { display: flex; gap: 10px; align-items: flex-start; flex-wrap: wrap; }
.planner .pl-name { flex: 1 1 260px; min-width: 0; }
.planner .pl-when { font-size: .84rem; color: var(--muted); }
.planner .pl-nums { display: flex; gap: 14px; font-variant-numeric: tabular-nums; font-weight: 700; }
.planner .pl-nums span { display: flex; flex-direction: column; align-items: flex-end; }
.planner .pl-nums small { font-size: .68rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; }
.planner .pl-x { border: 1px solid var(--border); background: var(--surface); color: var(--muted); border-radius: 8px; width: 30px; height: 30px; cursor: pointer; font-size: 1rem; }
.planner .pl-ctrls { display: flex; flex-wrap: wrap; gap: 8px 14px; margin-top: 8px; }
.planner .pl-ctrls:empty { display: none; }
.planner .pl-note { font-size: .8rem; color: var(--muted); margin-top: 6px; }
.planner .pl-warn { font-size: .82rem; color: var(--loss); margin-top: 6px; font-weight: 600; }
.planner .pl-tag { display: inline-block; font-size: .66rem; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; border-radius: 4px; padding: 1px 6px; background: var(--surface-2); color: var(--muted); vertical-align: middle; }
.planner .pl-tag.main { background: var(--accent-soft); color: var(--accent); }
.planner .pl-tag.od { background: var(--gold-soft); color: var(--gold); }
.planner .pl-tag.sc { background: var(--hit); color: var(--text); }
.planner .pl-actions, .planner .pl-share { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 10px 0; }
.planner a.pill { text-decoration: none; color: var(--text); }
.planner .pl-share input { font-size: .8rem; }
.planner .pl-filters { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; margin-bottom: 8px; }
.planner .pl-table td.pl-wrap { white-space: normal; min-width: 160px; }
.planner .pl-table td { vertical-align: top; }
.planner .pl-table .num { text-align: right; font-variant-numeric: tabular-nums; }
.planner tr.pl-busy td { opacity: .5; }
.planner .pl-add { border: 1px solid var(--accent); color: var(--accent); background: var(--surface); border-radius: 8px; padding: 3px 10px; cursor: pointer; font-weight: 600; white-space: nowrap; }
.planner .pl-more { margin-top: 12px; } .planner .pl-more summary { cursor: pointer; font-weight: 600; }
.planner .pl-more ul { padding-left: 18px; }
.planner .pl-tl { margin-bottom: 4px; }
.planner .pl-scroll { overflow-x: auto; }
.planner .pl-tlin { min-width: 720px; padding: 10px 12px 0; }
.planner .pl-ticks { position: relative; height: 18px; margin-left: 92px; font-size: .7rem; color: var(--muted); }
.planner .pl-ticks span { position: absolute; transform: translateX(-50%); }
.planner .pl-day { display: flex; align-items: flex-start; border-top: 1px solid var(--border); padding: 6px 0; }
.planner .pl-dl { width: 92px; flex: none; font-size: .8rem; font-weight: 600; padding-top: 6px; }
.planner .pl-track { position: relative; flex: 1; }
.planner .pl-odband { position: absolute; top: 0; bottom: 0; background: var(--gold-soft); opacity: .7; border-radius: 6px; }
.planner .pl-blk { position: absolute; height: 26px; border-radius: 6px; padding: 3px 7px; font-size: .74rem; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #fff; background: #4d7bc4; }
.planner .pl-blk.main { background: var(--accent); color: var(--surface); }
.planner .pl-blk.lim { background: #2f8c6b; }
.planner .pl-blk.od { background: var(--gold); color: var(--surface); }
.planner .pl-blk.custom { background: var(--muted); color: var(--surface); }
.planner .pl-blk.clash { outline: 2px solid var(--loss); outline-offset: 1px; }
.planner .pl-stats .v { font-variant-numeric: tabular-nums; }
.planner .pl-cart { margin-bottom: 8px; }
.planner .pl-sharebox img { display: block; width: 100%; max-width: 432px; height: auto; border-radius: 12px; margin: 10px 0; box-shadow: var(--shadow); background: #130e20; }
.planner .pl-sharebox input:not([type=checkbox]) { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 4px 8px; flex: 1; min-width: 0; }
.planner .pl-budget { display: flex; flex-wrap: wrap; gap: 8px 24px; font-variant-numeric: tabular-nums; }
.planner .pl-budget div { display: flex; flex-direction: column; }
.planner .pl-budget small { font-size: .7rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; }
.planner .pl-budget b { font-size: 1.1rem; }
.planner .pl-bar { height: 10px; border-radius: 999px; background: var(--surface-2); overflow: hidden; margin-top: 10px; }
.planner .pl-bar span { display: block; height: 100%; background: var(--win); border-radius: 999px; }
.planner .pl-bar span.over { background: var(--loss); }
.planner tr.pl-incart td { background: var(--accent-soft); }
.planner .pl-step { display: inline-flex; align-items: center; gap: 8px; }
.planner .pl-step button { width: 26px; height: 26px; border-radius: 7px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; font-weight: 700; }
.planner .pl-step b { min-width: 1.2em; text-align: center; }
.planner .pl-cart + .card input { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 7px; padding: 3px 6px; width: 100%; min-width: 120px; }
.planner .pl-cart + .card input[type=number] { width: 90px; min-width: 0; }
@media (max-width: 600px) { .planner .pl-nums { width: 100%; justify-content: space-between; }
  /* iOS zooms into smaller ones and stays zoomed */
  .planner input:not([type=checkbox]):not([type=range]), .planner select { font-size: 16px !important; }
  .planner .pl-f { max-width: 100%; } .planner .pl-f select { min-width: 0; } }
` }));
})();
