'use strict';
(() => {
  /* ---------- constants ---------- */
  const KEY = 'barbell-tracker:v1';
  const ZONES = {
    gray: ['Gray', '50–59%'], blue: ['Blue', '60–69%'], green: ['Green', '70–79%'],
    yellow: ['Yellow', '80–89%'], red: ['Red', '90–100%'],
  };
  const ZK = Object.keys(ZONES);
  const MEP_RATE = { gray: 1, blue: 2, green: 3, yellow: 4, red: 4 }; // MEPs per minute
  const STATUSES = ['scheduled', 'live', 'completed'];
  const UNITS = ['%', 'kg', 'lb'];
  const MEALS = [['Chicken & rice bowl', 650], ['Protein shake', 220], ['Greek yogurt', 150], ['Eggs & oats', 480],
    ['Turkey sandwich', 430], ['Salmon & potatoes', 590], ['Banana & peanut butter', 290]];
  const BURNS = [['Lifting session', 420, 75], ['Walk', 130, 30], ['Easy row', 210, 20], ['Bike', 260, 30], ['Resting burn, full day', 1900, 0]];
  const NOTES = ['Felt strong, snatch bar path good', 'Jerk lockout solid', 'Missed forward, stay over the bar',
    'Legs heavy, cut a set', 'Slept badly, kept it easy', 'Knees and wrists fine'];
  const LIFTS = ['Snatch', 'Power Snatch', 'Hang Snatch', 'Snatch Pull', 'Clean & Jerk', 'Clean', 'Power Clean', 'Clean Pull',
    'Push Jerk', 'Split Jerk', 'Push Press', 'Strict Press', 'Front Squat', 'Back Squat', 'Overhead Squat', 'Romanian Deadlift'];

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const p2 = n => String(n).padStart(2, '0');
  const dayKey = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const fromKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return dayKey(d); };
  const fmtDate = (k, o = { weekday: 'short', month: 'short', day: 'numeric' }) => fromKey(k).toLocaleDateString('en-US', o);
  const n0 = n => Math.round(n).toLocaleString('en-US');
  const sum = (a, f) => a.reduce((t, x) => t + (f(x) || 0), 0);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  /** Number in range, or null when blank or not a number. */
  const num = (v, lo = 0, hi = 99999) => {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const n = Number(String(v).replace(/,/g, ''));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null;
  };
  const int = (v, lo, hi) => { const n = num(v, lo, hi); return n === null ? null : Math.round(n); };
  const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').trim().slice(0, max);
  const clock = ms => {
    const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return h ? `${h}:${p2(m)}:${p2(s % 60)}` : `${p2(m)}:${p2(s % 60)}`;
  };
  const svg = (d, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const CHEV = svg('M9 5l7 7-7 7', 'chev'), BACK = svg('M15 5l-7 7 7 7', 'chev'), TICK = svg('M5 12.5l4.5 4.5L19 7.5'), X = svg('M6 6l12 12M18 6L6 18');
  const MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

  /* ---------- state: everything loaded or imported passes through normalize ---------- */
  const validDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && dayKey(fromKey(v)) === v;

  function normLift(l) {
    l = l && typeof l === 'object' ? l : {};
    const sets = int(l.sets, 1, 20) ?? 1;
    const done = Array.isArray(l.done) ? l.done : [];
    return {
      name: text(l.name, 60) || 'Lift', sets, reps: text(l.reps, 12) || '1', load: num(l.load, 0, 2000),
      unit: UNITS.includes(l.unit) ? l.unit : '%', zone: ZK.includes(l.zone) ? l.zone : 'green',
      done: Array.from({ length: sets }, (_, i) => done[i] === true),
    };
  }
  function normWorkout(w) {
    if (!w || typeof w !== 'object') return null;
    let status = STATUSES.includes(w.status) ? w.status : 'scheduled';
    const startedAt = status === 'live' ? num(w.startedAt, 0, Date.now()) : null;
    if (status === 'live' && startedAt === null) status = 'scheduled';
    return {
      id: text(w.id, 40) || uid(), title: text(w.title, 100) || 'Workout', date: validDay(w.date) ? w.date : dayKey(),
      duration: int(w.duration, 0, 600), lifts: Array.isArray(w.lifts) ? w.lifts.slice(0, 20).map(normLift) : [],
      notes: text(w.notes, 4000), status, startedAt, accMs: num(w.accMs, 0, 1e9) ?? 0,
      zones: Object.fromEntries(ZK.map(z => [z, int(w.zones?.[z], 0, 600)])),
      meps: int(w.meps, 0, 9999), avgHr: int(w.avgHr, 0, 250), peakHr: int(w.peakHr, 0, 250), sample: w.sample === true,
    };
  }
  function normEntry(e) {
    if (!e || typeof e !== 'object' || !['meal', 'burn', 'note'].includes(e.type)) return null;
    const ts = num(e.ts, 0, 8e15) ?? Date.now();
    return {
      id: text(e.id, 40) || uid(), type: e.type, text: text(e.text, 1000), ts, day: validDay(e.day) ? e.day : dayKey(new Date(ts)),
      kcal: e.type === 'note' ? 0 : int(e.kcal, 0, 20000) ?? 0, min: e.type === 'burn' ? int(e.min, 0, 1440) ?? 0 : 0,
    };
  }
  function unique(list) { const seen = new Set(); return list.filter(x => x && !seen.has(x.id) && seen.add(x.id)); }
  function normalize(s) {
    if (!s || typeof s !== 'object' || !Array.isArray(s.workouts) || !Array.isArray(s.entries)) throw new Error('Not a Barbell backup');
    return {
      v: 1, todayId: text(s.todayId, 40) || null, workouts: unique(s.workouts.map(normWorkout)), entries: unique(s.entries.map(normEntry)),
      goals: { in: int(s.goals?.in, 1, 20000) ?? 2600, out: int(s.goals?.out, 1, 20000) ?? 2800, min: int(s.goals?.min, 1, 1440) ?? 60 },
    };
  }

  function seed() {
    const t = dayKey();
    // [name, sets, reps, %, zone]
    const mk = (off, title, duration, lifts, extra = {}) => ({
      id: uid(), title, date: addDays(t, off), duration, sample: true,
      lifts: lifts.map(([name, sets, reps, load, zone]) => ({ name, sets, reps, load, unit: '%', zone, done: Array(sets).fill(off < 0) })),
      status: off < 0 ? 'completed' : 'scheduled', ...extra,
    });
    const z = (gray, blue, green, yellow, red) => ({ zones: { gray, blue, green, yellow, red }, meps: gray + blue * 2 + green * 3 + (yellow + red) * 4 });
    const today = mk(0, 'Snatch + Clean & Jerk — Meso 2 Wk 3', 90, [
      ['Snatch', 5, '2', 82, 'yellow'], ['Clean & Jerk', 4, '1+1', 85, 'red'], ['Front Squat', 3, '3', 80, 'green']]);
    return normalize({
      todayId: today.id, entries: [], workouts: [
        mk(-14, 'Snatch + Back Squat — Meso 2 Wk 1', 80, [['Snatch', 5, '3', 72, 'green'], ['Snatch Pull', 4, '3', 90, 'yellow'], ['Back Squat', 4, '5', 74, 'yellow']],
          { ...z(14, 22, 26, 13, 2), avgHr: 124, peakHr: 164, notes: 'First week back at volume. Kept rests honest.' }),
        mk(-12, 'Clean & Jerk + Press — Meso 2 Wk 1', 75, [['Clean & Jerk', 5, '2+1', 74, 'yellow'], ['Clean Pull', 4, '3', 92, 'green'], ['Strict Press', 4, '6', 68, 'blue']],
          { ...z(12, 24, 23, 11, 3), avgHr: 122, peakHr: 168 }),
        mk(-9, 'Power Snatch + Pulls — Meso 2 Wk 2', 70, [['Power Snatch', 6, '2', 70, 'green'], ['Snatch Pull', 4, '3', 95, 'yellow'], ['Romanian Deadlift', 3, '8', 55, 'blue']],
          { ...z(15, 21, 22, 9, 0), avgHr: 119, peakHr: 157, notes: 'Speed under the bar improving.' }),
        mk(-7, 'Snatch + Clean & Jerk — Meso 2 Wk 2', 90, [['Snatch', 5, '2', 78, 'yellow'], ['Clean & Jerk', 5, '1+1', 80, 'yellow'], ['Front Squat', 4, '3', 77, 'green']],
          { ...z(13, 25, 30, 16, 4), avgHr: 128, peakHr: 171, notes: 'One miss forward at 78%, fixed by staying over the bar.' }),
        mk(-5, 'Back Squat + Push Press — Meso 2 Wk 2', 70, [['Back Squat', 5, '4', 79, 'yellow'], ['Push Press', 4, '4', 75, 'green'], ['Overhead Squat', 3, '3', 65, 'blue']],
          { ...z(11, 18, 24, 14, 3), avgHr: 127, peakHr: 169 }),
        mk(-2, 'Pulls + Strict Press — Meso 2 Wk 3', 65, [['Clean Pull', 5, '3', 100, 'yellow'], ['Snatch Pull', 3, '3', 98, 'green'], ['Strict Press', 5, '5', 72, 'green']],
          { ...z(16, 20, 19, 8, 0), avgHr: 116, peakHr: 154, notes: 'Positions held at 100%.' }),
        today,
        mk(2, 'Back Squat + Jerk — Meso 2 Wk 3', 80, [['Back Squat', 5, '3', 84, 'yellow'], ['Split Jerk', 5, '2', 82, 'yellow'], ['Romanian Deadlift', 3, '6', 60, 'blue']]),
        mk(4, 'Power Variations — Meso 2 Wk 3', 65, [['Power Snatch', 5, '2', 73, 'green'], ['Power Clean', 5, '2', 75, 'green'], ['Push Press', 4, '3', 78, 'yellow']]),
        mk(7, 'Snatch + Clean & Jerk — Meso 2 Wk 4 Deload', 60, [['Snatch', 4, '2', 68, 'blue'], ['Clean & Jerk', 3, '1+1', 70, 'green'], ['Front Squat', 3, '2', 68, 'blue']]),
        mk(9, 'Squat + Press — Meso 2 Wk 4 Deload', 50, [['Back Squat', 3, '3', 68, 'green'], ['Strict Press', 3, '5', 62, 'blue']]),
      ],
    });
  }

  let saveFailed = false;
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(S)); saveFailed = false; }
    catch { if (!saveFailed) { saveFailed = true; toast('Not saved: browser storage is full or blocked. Export a backup.'); } }
  }
  function load() {
    let raw = null;
    try { raw = localStorage.getItem(KEY); } catch { /* storage blocked: run in memory */ }
    if (raw) {
      try { return normalize(JSON.parse(raw)); }
      catch { try { localStorage.setItem(KEY + ':damaged', raw); } catch { /* nothing else to try */ } }
    }
    return null;
  }
  let S = load();
  if (!S) { S = seed(); save(); }

  /* ---------- domain ---------- */
  const byId = id => S.workouts.find(w => w.id === id);
  const elapsed = w => w.accMs + (w.status === 'live' ? Math.max(0, Date.now() - w.startedAt) : 0);
  const setCount = w => ({ done: sum(w.lifts, l => l.done.filter(Boolean).length), total: sum(w.lifts, l => l.sets) });
  const zoneMin = w => sum(ZK, z => w.zones[z]);
  const zoneMeps = w => sum(ZK, z => (w.zones[z] || 0) * MEP_RATE[z]);
  const trained = w => (elapsed(w) >= 60000 ? Math.round(elapsed(w) / 60000) : zoneMin(w) || (w.status === 'completed' ? w.duration || 0 : 0));
  const rx = l => `${l.sets}×${l.reps}${l.load === null ? '' : ` @ ${l.load}${l.unit === '%' ? '%' : ' ' + l.unit}`}`;

  function todayWorkout() {
    const t = dayKey(), pinned = byId(S.todayId);
    if (pinned && pinned.date === t) return pinned;
    const same = S.workouts.filter(w => w.date === t);
    return S.workouts.find(w => w.status === 'live') || same.find(w => w.status !== 'completed') || same[0] || null;
  }
  function dayTotals(day) {
    const e = S.entries.filter(x => x.day === day);
    return { in: sum(e, x => x.type === 'meal' && x.kcal), out: sum(e, x => x.type === 'burn' && x.kcal), min: sum(e, x => x.min) };
  }
  const stopClock = w => { w.accMs = elapsed(w); w.startedAt = null; };
  /** Only one session runs at a time. Returns true if another one had to be paused. */
  function pauseOthers(w) {
    const live = S.workouts.filter(o => o !== w && o.status === 'live');
    for (const o of live) { stopClock(o); o.status = 'scheduled'; }
    return live.length > 0;
  }
  function setStatus(w, to) {
    if (w.status === to) return;
    const from = w.status;
    if (from === 'live') stopClock(w);
    if (to === 'live') {
      pauseOthers(w);
      w.startedAt = Date.now();
      if (from === 'scheduled') { w.date = dayKey(); S.todayId = w.id; }
    }
    w.status = to;
    save(); render();
    if (to === 'completed' && from === 'live') toast('Session completed', 'Log burn', () => entrySheet('burn', { text: 'Lifting session', min: trained(w) || '' }));
    if (to === 'scheduled' && from === 'live') toast('Timer paused. Tap Live to resume.');
  }
  function makeToday(w) {
    if (w.status === 'completed') {
      w = normWorkout({ ...structuredClone(w), id: uid(), status: 'scheduled', accMs: 0, zones: {}, meps: null, avgHr: null, peakHr: null, notes: '', sample: false,
        lifts: w.lifts.map(l => ({ ...l, done: [] })) });
      S.workouts.push(w);
    }
    w.date = dayKey(); S.todayId = w.id;
    const paused = pauseOthers(w);
    save(); go('#/today'); toast(`Set as today's workout${paused ? '. Your live session is paused.' : ''}`);
  }
  function addEntry(type, data) {
    const e = normEntry({ type, ...data, id: uid(), ts: Date.now(), day: dayKey() });
    S.entries.push(e); save(); render();
    toast(type === 'note' ? 'Note saved' : `${e.text}: ${n0(e.kcal)} kcal logged`, 'Undo', () => { S.entries = S.entries.filter(x => x.id !== e.id); save(); render(); });
  }
  /** Reads calories out of "chicken bowl 650", or adds up "eggs 200 cal and toast 150 cal". */
  function parseMeal(raw) {
    const s = raw.trim(), figure = '(\\d[\\d,]*(?:\\.\\d+)?)';
    const labelled = new RegExp(`${figure}\\s*(?:k?cals?|calories|kilocalories)\\b\\.?`, 'gi');
    const pattern = s.search(labelled) >= 0 ? labelled : new RegExp(`(?:^|\\s)${figure}\\.?$`, 'g');
    const found = [...s.matchAll(pattern)];
    if (!found.length) return { text: s, kcal: null };
    const rest = s.replace(pattern, ' ').replace(/\s+/g, ' ').replace(/ ,/g, ',').replace(/[\s,:–-]+$/, '').trim();
    return { text: rest || 'Meal', kcal: int(sum(found, m => num(m[1])), 0, 20000) };
  }

  /* ---------- shared view pieces ---------- */
  let popped = null;
  const seg = (label, act, opts, cur) => `<div class="seg" role="group" aria-label="${label}">${opts.map(([v, t]) =>
    `<button data-act="${act}" data-v="${v}" data-fk="${act}-${v}" aria-pressed="${v === cur}">${t}</button>`).join('')}</div>`;

  function sessionBlock(w) {
    const c = setCount(w), live = w.status === 'live';
    const status = live ? `<span class="timer num" data-timer="${esc(w.id)}" role="timer" aria-label="Elapsed time">${clock(elapsed(w))}</span>`
      : `<span class="timer idle num">${w.accMs ? `${clock(w.accMs)} ${w.status === 'completed' ? 'total' : 'paused'}` : w.status === 'completed' ? 'Session done' : 'Ready to lift'}</span>`;
    return `<div data-w="${esc(w.id)}">
      ${seg('Session status', 'status', [['scheduled', 'Scheduled'], ['live', (live ? '<span class="dot"></span>' : '') + 'Live'], ['completed', 'Completed']], w.status)}
      <div class="status-line">${status}<span class="count num">${c.done} of ${c.total} done</span></div>
      <div class="progress" role="progressbar" aria-label="Sets completed" aria-valuemin="0" aria-valuemax="${c.total}" aria-valuenow="${c.done}">
        ${w.lifts.map(l => `<div class="grp z-${l.zone}" style="flex:${l.sets}">${l.done.map(d => `<i class="${d ? 'on' : ''}"></i>`).join('')}</div>`).join('')}
      </div>
      <div>${w.lifts.map((l, i) => `<div class="lift z-${l.zone}">
        <div class="lift-top"><h3>${esc(l.name)}</h3><span class="rx num">${esc(rx(l))}</span></div>
        <span class="zone">${ZONES[l.zone][0]} zone, ${ZONES[l.zone][1]} max HR</span>
        <div class="plates">${l.done.map((d, j) => `<button class="plate num ${popped === `${w.id}-${i}-${j}` ? 'pop' : ''}" role="checkbox" aria-checked="${d}"
          aria-label="${esc(l.name)} set ${j + 1}" data-act="set" data-i="${i}" data-j="${j}" data-fk="set-${i}-${j}">${d ? TICK : j + 1}</button>`).join('')}
          ${l.sets > 1 ? `<button class="all" data-act="all" data-i="${i}" data-fk="all-${i}" aria-label="${l.done.every(Boolean) ? 'Clear' : 'Check'} all ${esc(l.name)} sets">${l.done.every(Boolean) ? 'Clear' : 'All'}</button>` : ''}
        </div></div>`).join('') || '<p class="muted" style="padding:14px 0">No lifts yet. Tap Edit to add some.</p>'}</div>
    </div>`;
  }

  const meter = (label, v, goal, unit, cls = '') => `<div class="meter ${cls}"><span>${label}</span>
    <div class="track"><i style="width:${Math.min(100, v / goal * 100)}%"></i></div>
    <span class="val num">${n0(v)} <span>/ ${n0(goal)}${unit}</span></span></div>`;

  function entryRow(e) {
    const time = new Date(e.ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const kind = { meal: 'Meal', burn: 'Burn', note: 'Note' }[e.type];
    return `<div class="item"><button class="edit" data-act="edit-entry" data-id="${esc(e.id)}"><div class="${e.type === 'note' ? '' : 'title'}">${esc(e.text)}</div>
      <div class="sub">${kind}, ${time}${e.min ? `, ${e.min} min` : ''}</div></button>
      ${e.type === 'note' ? '' : `<span class="kcal num">${e.type === 'burn' ? '−' : ''}${n0(e.kcal)}</span>`}
      <button class="del" data-act="del-entry" data-id="${esc(e.id)}" aria-label="Delete ${esc(e.text)}">${X}</button></div>`;
  }

  /* ---------- views ---------- */
  function viewToday() {
    const w = todayWorkout(), t = dayKey(), d = dayTotals(t), net = d.in - d.out;
    const next = S.workouts.filter(x => x.date > t && x.status === 'scheduled').sort((a, b) => a.date.localeCompare(b.date))[0];
    return `<header class="top"><div><h1>Today</h1><p class="date">${fmtDate(t, { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
      <a class="icon-btn" href="#/settings" aria-label="Settings and backup"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg></a></header>
    ${w ? `<section class="card" aria-label="Today's workout">
      <a class="hero-head" href="#/workout/${encodeURIComponent(w.id)}"><h2>${esc(w.title)}</h2>${CHEV}</a>
      <p class="meta">${[w.duration && `${w.duration} min planned`, plural(w.lifts.length, 'lift'), w.date !== t && `started ${fmtDate(w.date)}`].filter(Boolean).join(', ')}</p>
      ${sessionBlock(w)}
      <div class="row" style="margin-top:6px"><button class="btn" data-act="edit-workout" data-id="${esc(w.id)}">Edit</button>
      <a class="btn" href="#/workout/${encodeURIComponent(w.id)}">Log effort</a>
      <button class="btn" data-act="new-workout" aria-label="Add new workout">+ New</button></div></section>`
    : `<section class="card stack"><h2>No workout today</h2>
      ${next ? `<p class="muted">Next up ${fmtDate(next.date)}: ${esc(next.title)}</p><button class="btn primary" data-act="make-today" data-id="${esc(next.id)}">Do it today</button>` : '<p class="muted">Add a session to start tracking sets.</p>'}
      <button class="btn" data-act="new-workout">+ New Workout</button></section>`}
    <section class="card" aria-label="Calories in and out">
      <div class="net"><b class="num">${net < 0 ? '−' : ''}${n0(Math.abs(net))}</b><span class="muted">kcal ${net < 0 ? 'net deficit' : net > 0 ? 'net surplus' : 'net'}</span></div>
      <div class="meters">${meter('Calories In', d.in, S.goals.in, '')}${meter('Calories Out', d.out, S.goals.out, '', 'ember')}${meter('Active Minutes', d.min, S.goals.min, ' min', 'ember')}</div>
      <div class="row"><button class="btn primary" data-act="quick" data-v="meal">+ Meal</button><button class="btn primary" data-act="quick" data-v="burn">+ Burn</button></div>
    </section>`;
  }

  function workoutItem(w) {
    const c = setCount(w), late = w.status === 'scheduled' && w.date < dayKey();
    const tag = { live: 'Live', completed: `${c.done}/${c.total}`, scheduled: late ? 'Missed' : '' }[w.status];
    return `<a class="item" href="#/workout/${encodeURIComponent(w.id)}"><div class="day"><span>${fmtDate(w.date, { weekday: 'short' })}</span><b class="num">${fromKey(w.date).getDate()}</b><span>${fmtDate(w.date, { month: 'short' })}</span></div>
      <div class="body"><div class="title">${esc(w.title)}</div><div class="sub">${esc(w.lifts.map(l => `${l.name} ${rx(l)}`).join(', '))}</div></div>
      ${tag ? `<span class="tag num ${w.status}">${tag}</span>` : ''}${CHEV}</a>`;
  }
  function viewWorkouts() {
    const t = dayKey(), monday = addDays(t, -((fromKey(t).getDay() + 6) % 7)), sunday = addDays(monday, 6);
    const week = S.workouts.filter(w => w.date >= monday && w.date <= sunday);
    const asc = [...S.workouts].sort((a, b) => a.date.localeCompare(b.date));
    const group = (title, l) => (l.length ? `<h2 class="section">${title}</h2><section class="card list">${l.map(workoutItem).join('')}</section>` : '');
    return `<header class="top"><h1>Workouts</h1></header>
    <section class="card"><p class="label" style="margin-bottom:8px">This week, ${fmtDate(monday, { month: 'short', day: 'numeric' })} to ${fmtDate(sunday, { month: 'short', day: 'numeric' })}</p>
      <div class="totals num"><div><b>${week.filter(w => w.status === 'completed').length}/${week.length}</b><span>Sessions</span></div>
      <div><b>${sum(week, w => setCount(w).done)}</b><span>Sets</span></div>
      <div><b>${n0(sum(week, trained))}</b><span>Minutes</span></div>
      <div><b>${n0(sum(week, w => w.meps))}</b><span>MEPs</span></div></div></section>
    <button class="btn primary wide" data-act="new-workout">+ New Workout</button>
    ${group('Today', asc.filter(w => w.date === t))}
    ${group('Upcoming', asc.filter(w => w.date > t))}
    ${group('Recent', asc.filter(w => w.date < t).reverse())}
    ${S.workouts.length ? '' : '<p class="muted" style="text-align:center;padding:32px 0">No workouts yet.</p>'}`;
  }

  const zoneBar = w => {
    const total = zoneMin(w);
    return `<div class="status-line" style="margin-top:0"><h2 style="font-size:20px">MyZone effort</h2><span class="count num">${n0(total)} min</span></div>
      <div class="zonebar" role="img" aria-label="${ZK.map(z => `${ZONES[z][0]} ${w.zones[z] || 0} minutes`).join(', ')}">${ZK.filter(z => w.zones[z]).map(z => `<i class="z-${z}" style="flex:${w.zones[z]}"></i>`).join('')}</div>`;
  };
  const mepHint = w => {
    const e = zoneMeps(w);
    return e && e !== w.meps ? `<button class="btn wide" data-act="fill-meps">Use ${n0(e)} MEPs from zone minutes</button>` : '';
  };
  const numField = (label, f, v, ph = '') => `<label class="field"><span>${label}</span><input type="number" inputmode="numeric" min="0" data-f="${f}" value="${v ?? ''}" placeholder="${ph}"></label>`;

  function viewWorkout(id) {
    const w = byId(id);
    if (!w) return `<a class="back" href="#/workouts">${BACK}Workouts</a><p class="muted" style="padding:32px 0">This workout was deleted.</p>`;
    const isToday = todayWorkout() === w;
    return `<header class="top"><a class="back" href="${isToday ? '#/today' : '#/workouts'}">${BACK}${isToday ? 'Today' : 'Workouts'}</a>
      <button class="btn" data-act="edit-workout" data-id="${esc(w.id)}">Edit</button></header>
    <section class="card"><h1 style="font-size:25px;line-height:1.15;letter-spacing:-.02em;text-wrap:balance;overflow-wrap:anywhere">${esc(w.title)}</h1>
      <p class="meta">${fmtDate(w.date, { weekday: 'long', month: 'long', day: 'numeric' })}${w.duration ? `, ${w.duration} min planned` : ''}</p>${sessionBlock(w)}
      ${w.accMs && w.status !== 'live' ? `<button class="btn wide" data-act="reset-timer" data-id="${esc(w.id)}">Reset timer</button>` : ''}</section>
    <section class="card" data-detail="${esc(w.id)}"><div id="zonebar">${zoneBar(w)}</div>
      <div class="zones">${ZK.map(z => `<label class="z-${z}">${ZONES[z][0]}<input class="num" type="number" inputmode="numeric" min="0" data-f="z-${z}" value="${w.zones[z] ?? ''}" placeholder="0" aria-label="${ZONES[z][0]} zone minutes"></label>`).join('')}</div>
      <div class="g3" style="margin:14px 0 10px">${numField('MEPs', 'meps', w.meps)}${numField('Avg HR', 'avgHr', w.avgHr, 'bpm')}${numField('Peak HR', 'peakHr', w.peakHr, 'bpm')}</div>
      <div id="mephint">${mepHint(w)}</div></section>
    <section class="card" data-detail="${esc(w.id)}"><label class="field"><span>Session notes</span><textarea data-f="notes" maxlength="4000" placeholder="How did it move?">${esc(w.notes)}</textarea></label></section>
    <div class="stack">${isToday ? '' : `<button class="btn primary" data-act="make-today" data-id="${esc(w.id)}">${w.status === 'completed' ? 'Repeat this today' : "Set as today's workout"}</button>`}
      <button class="btn danger" data-act="del-workout" data-id="${esc(w.id)}">Delete workout</button></div>`;
  }

  const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  const draft = { mode: 'meal', text: '', kcal: '' };
  let rec = null, micNote = Speech ? '' : "Voice entry isn't available in this browser. Type below, or use the mic key on your keyboard.";

  function viewLog() {
    const meal = draft.mode === 'meal', t = dayKey(), d = dayTotals(t);
    const list = day => S.entries.filter(e => e.day === day).sort((a, b) => b.ts - a.ts);
    const now = list(t);
    const past = [...new Set(S.entries.map(e => e.day))].filter(k => k !== t).sort().reverse().slice(0, 14);
    return `<header class="top"><h1>Fast log</h1></header>
    <section class="card stack">${seg('Entry type', 'mode', [['meal', 'Meal'], ['note', 'Training note']], draft.mode)}
      ${Speech ? `<button class="mic ${rec ? 'on' : ''}" data-act="mic" data-fk="mic">${MIC}<span>${rec ? 'Listening, tap to stop' : 'Tap to Speak'}</span></button>` : ''}
      <p class="hint" id="mic-note" role="status" ${micNote ? '' : 'hidden'}>${esc(micNote)}</p>
      <form class="stack" data-form="log">
        <label class="field"><span>${meal ? 'What did you eat?' : 'Training note'}</span><textarea data-draft="text" maxlength="1000" style="min-height:${meal ? 60 : 96}px" placeholder="${meal ? 'Chicken & rice bowl 650' : 'Felt strong, snatch bar path good'}">${esc(draft.text)}</textarea></label>
        ${meal ? `<label class="field"><span>Calories</span><input data-draft="kcal" type="number" inputmode="numeric" min="0" max="20000" value="${esc(draft.kcal)}" placeholder="kcal, or put it in the text above"></label>` : ''}
        <button class="btn primary">${meal ? 'Log meal' : 'Save note'}</button></form></section>
    <h2 class="section">One-tap ${meal ? 'meals' : 'notes'}</h2>
    <div class="chips">${meal ? MEALS.map(([n, k], i) => `<button class="chip" data-act="preset" data-v="meal" data-i="${i}">${esc(n)}<b class="num">${k}</b></button>`).join('')
      : NOTES.map((n, i) => `<button class="chip" data-act="preset" data-v="note" data-i="${i}">${esc(n)}</button>`).join('')}</div>
    <h2 class="section">Today <small class="num">${n0(d.in)} in, ${n0(d.out)} out</small></h2>
    ${now.length ? `<section class="card list">${now.map(entryRow).join('')}</section>` : '<p class="muted" style="padding:0 4px">Nothing logged yet.</p>'}
    ${past.map(k => { const p = dayTotals(k); return `<h2 class="section">${fmtDate(k)} <small class="num">${n0(p.in)} in, ${n0(p.out)} out</small></h2><section class="card list">${list(k).map(entryRow).join('')}</section>`; }).join('')}`;
  }

  function viewSettings() {
    const samples = S.workouts.filter(w => w.sample).length;
    return `<a class="back" href="#/today">${BACK}Today</a><header class="top"><h1>Settings</h1></header>
    <section class="card"><h2 style="font-size:20px;margin-bottom:10px">Daily targets</h2>
      <div class="g3" data-goals>${numField('Calories in', 'in', S.goals.in)}${numField('Calories out', 'out', S.goals.out)}${numField('Active min', 'min', S.goals.min)}</div></section>
    <section class="card stack"><h2 style="font-size:20px">Backup</h2>
      <p class="muted">Everything lives on this device only. Export now and then, and save the file to iCloud Drive.</p>
      <button class="btn primary" data-act="export">Export backup (JSON)</button><button class="btn" data-act="import">Import backup</button></section>
    <section class="card stack"><h2 style="font-size:20px">Data</h2>
      <p class="muted">${plural(S.workouts.length, 'workout')}, ${S.entries.length} log entries.</p>
      ${samples ? `<button class="btn" data-act="clear-samples">Remove ${plural(samples, 'sample workout')}</button>` : ''}
      <button class="btn danger" data-act="reset">Erase everything</button></section>`;
  }

  /* ---------- router ---------- */
  const go = h => { if (location.hash === h) render(); else location.hash = h; };
  let lastRoute = null, renderedDay = dayKey();
  function render() {
    let [, page = 'today', id = ''] = location.hash.split('/');
    try { id = decodeURIComponent(id); } catch { id = ''; }
    const views = { today: viewToday, workouts: viewWorkouts, workout: viewWorkout, log: viewLog, settings: viewSettings };
    if (!Object.hasOwn(views, page)) page = 'today';
    const route = page + '/' + id, fk = document.activeElement?.dataset?.fk;
    if (rec && page !== 'log') stopMic();
    $('#view').innerHTML = views[page](id);
    popped = null; renderedDay = dayKey();
    const w = page === 'workout' && byId(id);
    const tab = page === 'settings' || (w && w === todayWorkout()) ? 'today' : page === 'workout' ? 'workouts' : page;
    for (const a of $$('.tabs a')) a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
    if (route !== lastRoute) {
      scrollTo(0, 0);
      if (lastRoute !== null) $('#view').focus({ preventScroll: true });
    } else if (fk) $(`#view [data-fk="${CSS.escape(fk)}"]`)?.focus({ preventScroll: true });
    lastRoute = route;
  }

  /* ---------- toast ---------- */
  let toastTimer, toastFn;
  function toast(msg, action, fn) {
    const el = $('#toast');
    toastFn = fn;
    el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button data-act="toast">${esc(action)}</button>` : ''}`;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5500 : 3000);
  }

  /* ---------- sheets ---------- */
  const sheet = $('#sheet');
  let editing = null; // { kind: 'entry' | 'workout', ... }
  function openSheet(title, form, body, saveLabel = 'Save') {
    sheet.innerHTML = `<form data-form="${form}" novalidate><div class="sheet-head"><button type="button" data-act="close">Cancel</button><h2 id="sheet-title" tabindex="-1" autofocus>${title}</h2><button>${saveLabel}</button><p class="problem" role="alert"></p></div><div class="stack">${body}</div></form>`;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }
  /** A toast would sit behind the modal sheet, so say it inside. */
  const problem = msg => { $('.problem', sheet).textContent = msg; };
  function entrySheet(type, vals = {}, id = null) {
    editing = { kind: 'entry', type, id };
    const presets = type === 'meal' ? MEALS : type === 'burn' ? BURNS : [];
    openSheet(`${id ? 'Edit' : 'Add'} ${type}`, 'entry', `
      ${!id && presets.length ? `<div class="chips">${presets.map(([n, k, m], i) => `<button type="button" class="chip" data-act="preset" data-v="${type}" data-i="${i}">${esc(n)}<b class="num">${n0(k)}</b>${m ? ` <span class="hint">${m} min</span>` : ''}</button>`).join('')}</div>` : ''}
      <label class="field"><span>${type === 'note' ? 'Note' : 'Name'}</span>${type === 'note' ? `<textarea name="text" maxlength="1000">${esc(vals.text)}</textarea>`
        : `<input name="text" maxlength="200" autocomplete="off" value="${esc(vals.text)}" placeholder="${type === 'meal' ? 'Chicken & rice bowl' : 'Lifting session'}">`}</label>
      ${type === 'note' ? '' : `<div class="${type === 'burn' ? 'g2' : ''}"><label class="field"><span>Calories</span><input name="kcal" type="number" inputmode="numeric" min="0" value="${esc(vals.kcal)}" placeholder="kcal"></label>
      ${type === 'burn' ? `<label class="field"><span>Active minutes</span><input name="min" type="number" inputmode="numeric" min="0" value="${esc(vals.min)}" placeholder="min"></label>` : ''}</div>`}
      ${type === 'burn' && !id ? '<p class="hint">Net only counts what you log here. Add resting burn once a day for a true deficit.</p>' : ''}`, id ? 'Save' : 'Add');
  }
  function saveEntry(form) {
    const f = new FormData(form), { type, id } = editing;
    let txt = text(f.get('text') ?? '', 1000), kcal = int(f.get('kcal'), 0, 20000);
    const min = int(f.get('min'), 0, 1440) ?? 0;
    if (type === 'meal' && kcal === null) ({ text: txt, kcal } = parseMeal(txt));
    if (type === 'note' && !txt) return problem('Write a note first');
    if (type === 'meal' && kcal === null) return problem('Add the calories');
    if (type === 'burn' && kcal === null && !min) return problem('Add calories or active minutes');
    const data = { text: txt || (type === 'meal' ? 'Meal' : 'Activity'), kcal, min };
    sheet.close();
    if (!id) return addEntry(type, data);
    const e = S.entries.find(x => x.id === id);
    if (e) { Object.assign(e, normEntry({ ...e, ...data })); save(); render(); }
  }

  function workoutSheet(w) {
    editing = { kind: 'workout', id: w?.id ?? null, draft: w ? structuredClone(w) : {
      title: '', date: dayKey(), duration: 75, notes: '', lifts: [{ name: '', sets: 5, reps: '2', load: 75, unit: '%', zone: 'yellow', done: [] }] } };
    drawWorkoutSheet();
  }
  function drawWorkoutSheet() {
    const d = editing.draft, top = sheet.open ? sheet.scrollTop : 0;
    openSheet(editing.id ? 'Edit workout' : 'New workout', 'workout', `
      <label class="field"><span>Title</span><input name="title" maxlength="100" autocomplete="off" value="${esc(d.title)}" placeholder="Snatch + Front Squat"></label>
      <div class="g2"><label class="field"><span>Date</span><input name="date" type="date" value="${esc(d.date)}"></label>
      <label class="field"><span>Duration (min)</span><input name="duration" type="number" inputmode="numeric" min="0" value="${esc(d.duration)}"></label></div>
      ${d.lifts.map((l, i) => `<fieldset class="editor-lift" style="margin:0;min-width:0" data-lift="${i}" aria-label="Lift ${i + 1}">
        <div class="head"><span class="label">Lift ${i + 1}</span><button type="button" data-act="rm-lift" data-i="${i}">Remove</button></div>
        <input data-k="name" list="lifts" maxlength="60" autocomplete="off" aria-label="Lift name" value="${esc(l.name)}" placeholder="Snatch">
        <div class="g2"><label class="field"><span>Sets</span><input data-k="sets" type="number" inputmode="numeric" min="1" max="20" value="${esc(l.sets)}"></label>
        <label class="field"><span>Reps</span><input data-k="reps" maxlength="12" autocomplete="off" value="${esc(l.reps)}" placeholder="2 or 1+1"></label></div>
        <div class="g2"><label class="field"><span>Load</span><input data-k="load" type="number" inputmode="decimal" step="any" min="0" value="${esc(l.load)}" placeholder="Optional"></label>
        <label class="field"><span>Unit</span><select data-k="unit">${UNITS.map(u => `<option value="${u}" ${u === l.unit ? 'selected' : ''}>${u === '%' ? '% of max' : u}</option>`).join('')}</select></label></div>
        <label class="field"><span>Target zone</span><select data-k="zone">${ZK.map(z => `<option value="${z}" ${z === l.zone ? 'selected' : ''}>${ZONES[z].join(', ')}</option>`).join('')}</select></label>
      </fieldset>`).join('')}
      <button type="button" class="btn" data-act="add-lift">+ Add lift</button>
      <label class="field"><span>Notes</span><textarea name="notes" maxlength="4000" placeholder="Cues, rest times, warm-up">${esc(d.notes)}</textarea></label>
      <datalist id="lifts">${LIFTS.map(l => `<option value="${esc(l)}">`).join('')}</datalist>`);
    sheet.scrollTop = top;
  }
  function readWorkoutSheet() {
    const d = editing.draft, form = $('form', sheet);
    for (const k of ['title', 'date', 'duration', 'notes']) d[k] = form.elements[k].value;
    for (const el of $$('[data-lift]', form)) for (const i of $$('[data-k]', el)) d.lifts[el.dataset.lift][i.dataset.k] = i.value;
    return d;
  }
  function saveWorkout() {
    const d = readWorkoutSheet();
    const lifts = d.lifts.filter(l => l.name.trim());
    if (!lifts.length) return problem('Name at least one lift');
    if (lifts.length < d.lifts.length) return problem('Name every lift, or remove the blank one');
    if (!validDay(d.date)) return problem('Pick a date');
    const title = d.title.trim() || lifts.slice(0, 2).map(l => l.name.trim()).join(' + ');
    // The session may have moved on while the sheet was open, so only take the edited fields.
    const old = editing.id && byId(editing.id);
    const edited = { title, date: d.date, duration: d.duration, notes: d.notes, lifts, sample: false };
    const w = normWorkout(old ? { ...old, ...edited } : edited);
    if (old) S.workouts[S.workouts.indexOf(old)] = w;
    else {
      S.workouts.push(w);
      if (w.date === dayKey() && todayWorkout()?.status !== 'live') S.todayId = w.id;
    }
    sheet.close(); save(); render();
    toast(old ? 'Workout updated' : w.date === dayKey() ? 'Workout added to today' : `Workout added for ${fmtDate(w.date)}`);
  }

  /* ---------- speech ---------- */
  function micUi() {
    const b = $('.mic'), n = $('#mic-note');
    if (b) { b.classList.toggle('on', !!rec); $('span', b).textContent = rec ? 'Listening, tap to stop' : 'Tap to Speak'; }
    if (n) { n.textContent = micNote; n.hidden = !micNote; }
  }
  let hearing = 0; // results from any earlier recording are ignored
  function dropMic() { hearing++; stopMic(); }
  function stopMic() { const r = rec; rec = null; try { r?.stop(); } catch { /* already stopped */ } micUi(); }
  function startMic() {
    const r = new Speech(), base = draft.text.trim(), mode = draft.mode, mine = ++hearing;
    let heard = '';
    micNote = '';
    r.lang = 'en-US'; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = ev => {
      if (mine !== hearing) return;
      heard = [...ev.results].map(x => x[0].transcript).join(' ').trim();
      draft.text = [base, heard].filter(Boolean).join(' ');
      const el = $('[data-draft=text]'); if (el) el.value = draft.text;
    };
    r.onerror = ev => {
      if (mine !== hearing || ev.error === 'aborted') return;
      micNote = {
        'not-allowed': 'Microphone or dictation is off for this app. Type below, or use the mic key on your keyboard.',
        'service-not-allowed': "Voice entry isn't available here. Type below, or use the mic key on your keyboard.",
        'audio-capture': 'No microphone found. Type your entry below.', 'no-speech': "Didn't catch that. Tap to try again, or type below.",
        network: 'Voice entry needs a connection. Type your entry below.',
      }[ev.error] || 'Voice entry stopped. Type your entry below.';
      micUi();
    };
    r.onend = () => {
      if (rec === r) rec = null;
      if (mine !== hearing) return micUi();
      if (heard && mode === 'meal') {
        const m = parseMeal(draft.text);
        if (m.kcal !== null) {
          Object.assign(draft, { text: m.text, kcal: String(m.kcal) });
          for (const el of $$('[data-draft]')) el.value = draft[el.dataset.draft];
        }
        micNote = m.kcal === null ? 'Got it. Add calories, then log it.' : 'Got it. Check it, then log it.';
      } else if (heard) micNote = 'Got it. Check it, then save.';
      micUi();
    };
    try { r.start(); rec = r; } catch { micNote = "Voice entry couldn't start. Type your entry below."; }
    micUi();
  }

  /* ---------- backup ---------- */
  async function exportBackup() {
    const name = `barbell-backup-${dayKey()}.json`, json = JSON.stringify({ app: 'barbell-tracker', exportedAt: new Date().toISOString(), ...S }, null, 2);
    const file = new File([json], name, { type: 'application/json' });
    // The share sheet is the dependable way to save a file from a Home Screen app.
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(file), a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('Backup exported');
  }
  async function importBackup(file) {
    let next;
    try { next = normalize(JSON.parse(await file.text())); } catch { return toast("That file isn't a Barbell backup. Nothing changed."); }
    if (!confirm(`Replace everything on this device with this backup? It has ${plural(next.workouts.length, 'workout')} and ${next.entries.length} log entries.`)) return;
    const prev = S;
    S = next; save(); go('#/today');
    toast('Backup imported', 'Undo', () => { S = prev; save(); render(); });
  }

  /* ---------- actions ---------- */
  function removeWithUndo(list, id, msg) {
    const i = S[list].findIndex(x => x.id === id);
    if (i < 0) return;
    const [gone] = S[list].splice(i, 1);
    save();
    toast(msg, 'Undo', () => { S[list].splice(i, 0, gone); save(); render(); });
  }
  const ACTIONS = {
    status: el => setStatus(byId(el.closest('[data-w]').dataset.w), el.dataset.v),
    set(el) {
      const w = byId(el.closest('[data-w]').dataset.w), { i, j } = el.dataset, d = w.lifts[i].done;
      d[j] = !d[j]; popped = d[j] ? `${w.id}-${i}-${j}` : null;
      save(); render();
    },
    all(el) {
      const l = byId(el.closest('[data-w]').dataset.w).lifts[el.dataset.i];
      l.done = l.done.map(() => !l.done.every(Boolean));
      save(); render();
    },
    'edit-workout': el => workoutSheet(byId(el.dataset.id)),
    'new-workout': () => workoutSheet(null),
    'make-today': el => makeToday(byId(el.dataset.id)),
    'del-workout'(el) { removeWithUndo('workouts', el.dataset.id, 'Workout deleted'); go('#/workouts'); },
    'reset-timer'(el) { const w = byId(el.dataset.id), ms = w.accMs; w.accMs = 0; save(); render(); toast('Timer reset', 'Undo', () => { w.accMs = ms; save(); render(); }); },
    'fill-meps'(el) {
      const w = byId(el.closest('[data-detail]').dataset.detail);
      w.meps = zoneMeps(w); save(); $('[data-f=meps]').value = w.meps; $('#mephint').innerHTML = '';
    },
    'add-lift'() { readWorkoutSheet().lifts.push({ name: '', sets: 3, reps: '3', load: '', unit: '%', zone: 'green', done: [] }); drawWorkoutSheet(); },
    'rm-lift'(el) { readWorkoutSheet().lifts.splice(el.dataset.i, 1); drawWorkoutSheet(); },
    quick: el => entrySheet(el.dataset.v),
    preset(el) {
      if (sheet.open) sheet.close();
      const type = el.dataset.v, p = { meal: MEALS, burn: BURNS, note: NOTES }[type][el.dataset.i];
      addEntry(type, type === 'note' ? { text: p } : { text: p[0], kcal: p[1], min: p[2] });
    },
    'edit-entry'(el) { const e = S.entries.find(x => x.id === el.dataset.id); entrySheet(e.type, e, e.id); },
    'del-entry'(el) { removeWithUndo('entries', el.dataset.id, 'Entry deleted'); render(); },
    mode(el) { dropMic(); draft.mode = el.dataset.v; if (Speech) micNote = ''; render(); },
    mic: () => (rec ? stopMic() : startMic()),
    close: () => sheet.close(),
    toast() { $('#toast').classList.remove('show'); const f = toastFn; toastFn = null; f?.(); },
    export: exportBackup,
    import: () => $('#import-file').click(),
    'clear-samples'() {
      const prev = S.workouts;
      S.workouts = prev.filter(w => !w.sample); save(); render();
      toast('Sample workouts removed', 'Undo', () => { S.workouts = prev; save(); render(); });
    },
    reset() {
      if (!confirm('Erase all workouts, meals and notes on this device? This cannot be undone.')) return;
      S = normalize({ workouts: [], entries: [] }); save(); go('#/today'); toast('Everything erased');
    },
  };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (el) ACTIONS[el.dataset.act]?.(el);
    else if (e.target === sheet && editing?.kind === 'entry') sheet.close(); // backdrop tap
  });
  document.addEventListener('submit', e => {
    e.preventDefault();
    const kind = e.target.dataset.form;
    if (kind === 'entry') saveEntry(e.target);
    if (kind === 'workout') saveWorkout();
    if (kind === 'log') {
      dropMic();
      const meal = draft.mode === 'meal';
      let txt = draft.text.trim(), kcal = int(draft.kcal, 0, 20000);
      if (meal && kcal === null) ({ text: txt, kcal } = parseMeal(txt));
      if (meal ? kcal === null : !txt) return toast(meal ? 'Add the calories' : 'Write a note first');
      Object.assign(draft, { text: '', kcal: '' }); if (Speech) micNote = '';
      document.activeElement?.blur();
      addEntry(draft.mode, { text: txt || 'Meal', kcal });
    }
  });
  document.addEventListener('input', e => {
    const el = e.target, d = el.dataset;
    if (d.draft) { draft[d.draft] = el.value; return; }
    const box = el.closest('[data-detail]');
    if (box && d.f) {
      const w = byId(box.dataset.detail);
      if (!w) return;
      if (d.f.startsWith('z-')) w.zones[d.f.slice(2)] = int(el.value, 0, 600);
      else if (d.f === 'notes') w.notes = el.value;
      else w[d.f] = int(el.value, 0, d.f === 'meps' ? 9999 : 250);
      save();
      if (d.f !== 'notes') { $('#zonebar').innerHTML = zoneBar(w); $('#mephint').innerHTML = mepHint(w); }
    } else if (el.closest('[data-goals]')) {
      const v = int(el.value, 1, d.f === 'min' ? 1440 : 20000);
      if (v !== null) { S.goals[d.f] = v; save(); }
    }
  });
  $('#import-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); });

  /* ---------- lifecycle ---------- */
  const busy = () => sheet.open || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  function tick() {
    for (const el of $$('[data-timer]')) { const w = byId(el.dataset.timer); if (w) el.textContent = clock(elapsed(w)); }
    if (renderedDay !== dayKey() && !busy()) render(); // midnight rollover
  }
  setInterval(tick, 1000);
  addEventListener('pageshow', tick);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  addEventListener('hashchange', () => { if (sheet.open) sheet.close(); render(); });
  addEventListener('storage', e => { if (e.key === KEY && e.newValue) { const n = load(); if (n) { S = n; if (!busy()) render(); } } });
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('./sw.js').catch(() => {});
  render();
})();
