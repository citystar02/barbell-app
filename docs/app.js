'use strict';
const startApp = () => {
  const PLAN = window.BARBELL_PLAN;
  /* ---------- constants ---------- */
  const KEY = 'barbell-tracker:v1';
  const ZONES = {
    gray: ['Gray', '50–59%'], blue: ['Blue', '60–69%'], green: ['Green', '70–79%'],
    yellow: ['Yellow', '80–89%'], red: ['Red', '90–100%'],
  };
  const ZK = Object.keys(ZONES);
  const STATUSES = ['scheduled', 'live', 'completed'];
  /** What a load is measured in: a percentage of one of the five maxes, a bare percentage, or a weight. */
  const MAXES = { snatch: 'Snatch', cj: 'Clean & Jerk', back: 'Back Squat', front: 'Front Squat', deadlift: 'Conventional Deadlift' };
  const MK = Object.keys(MAXES);
  const UNITS = [...MK, '%', 'kg', 'lb'];
  const maxFor = name => [[/front squat/i, 'front'], [/overhead squat/i, '%'], [/back squat/i, 'back'], [/snatch/i, 'snatch'], [/clean|jerk/i, 'cj'],
    [/romanian|\brdl\b|stiff/i, '%'], [/deadlift/i, 'deadlift']]
    .find(([re]) => re.test(name))?.[1] ?? '%';
  const MEALS = [['Chicken & rice bowl', 650], ['Protein shake', 220], ['Greek yogurt', 150], ['Eggs & oats', 480],
    ['Turkey sandwich', 430], ['Salmon & potatoes', 590], ['Banana & peanut butter', 290]];
  const NOTES = ['Felt strong, snatch bar path good', 'Jerk lockout solid', 'Missed forward, stay over the bar',
    'Legs heavy, cut a set', 'Slept badly, kept it easy', 'Knees and wrists fine'];
  const LIFTS = ['Snatch', 'Power Snatch', 'Hang Snatch', 'Snatch Pull', 'Clean & Jerk', 'Clean', 'Power Clean', 'Clean Pull',
    'Push Jerk', 'Split Jerk', 'Push Press', 'Strict Press', 'Front Squat', 'Back Squat', 'Overhead Squat', 'Conventional Deadlift', 'Romanian Deadlift'];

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

  /* ---------- appearance: stored apart from the workouts, so it can never damage them ---------- */
  const LOOK_KEY = 'barbell-appearance:v1', PHOTO_EDGE = 1600;
  const SLIDERS = { blur: [0, 28, 10], opacity: [40, 90, 60], posY: [0, 100, 50] }; // lowest, highest, default
  const normLook = s => ({ ...Object.fromEntries(Object.entries(SLIDERS).map(([k, [lo, hi, start]]) => [k, int(s?.[k], lo, hi) ?? start])), hasPhoto: s?.hasPhoto === true });
  function loadLook() { try { return normLook(JSON.parse(localStorage.getItem(LOOK_KEY))); } catch { return normLook(null); } }
  let look = loadLook(), lookNote = '', photoBusy = false, photoTurn = 0;
  function applyLook() {
    const css = document.documentElement.style;
    css.setProperty('--glass-blur', `${look.blur}px`);
    css.setProperty('--glass-alpha', look.opacity / 100);
    css.setProperty('--bg-pos-y', `${look.posY}%`);
    // Phone photos are wider than the screen, so they fill it with no height to spare. Zoom in off centre, or the position slider would do nothing.
    css.setProperty('--bg-zoom', 1 + Math.abs(look.posY - 50) / 50 * 0.3);
  }
  applyLook();
  function saveLook() {
    try { localStorage.setItem(LOOK_KEY, JSON.stringify(look)); } catch { lookNote = 'Not saved: browser storage is full or blocked.'; }
  }
  /** Settings draws the controls once. This fills them in, so a drag never loses its slider. */
  function lookUi() {
    const box = $('#look');
    if (!box) return;
    for (const el of $$('[data-look]', box)) {
      const shown = `${look[el.dataset.look]}${el.dataset.look === 'blur' ? ' px' : '%'}`;
      el.value = look[el.dataset.look]; el.setAttribute('aria-valuetext', shown); $('output', el.parentElement).textContent = shown;
    }
    $('[data-look=posY]', box).disabled = !look.hasPhoto;
    const choose = $('[data-act=photo]', box), remove = $('[data-act=remove-photo]', box), note = $('#look-note');
    choose.textContent = look.hasPhoto ? 'Change photo' : 'Choose photo';
    choose.disabled = remove.disabled = photoBusy; remove.hidden = !look.hasPhoto;
    note.textContent = lookNote; note.hidden = !lookNote;
  }

  /** One request on the photo store. Rejects when IndexedDB is missing, blocked or full. */
  const photoDb = (mode, run) => new Promise((done, fail) => {
    const open = indexedDB.open('barbell-appearance', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('bg');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('bg', mode), req = run(tx.objectStore('bg'));
        tx.oncomplete = () => { db.close(); done(req.result); };
        tx.onabort = () => { db.close(); fail(tx.error); };
      } catch (e) { db.close(); fail(e); }
    };
  });
  const dropImage = img => URL.revokeObjectURL(img.src);
  /** A decoded image that owns an object URL: show it, or drop it. */
  async function imageOf(blob) {
    const img = Object.assign(new Image(), { alt: '', src: URL.createObjectURL(blob) });
    try { await img.decode(); return img; } catch (e) { dropImage(img); throw e; }
  }
  function showPhoto(img) {
    const old = $('#bg img');
    $('#bg')?.replaceChildren(...(img ? [img] : []));
    if (old) dropImage(old);
  }
  /** A camera photo is several MB. The screen needs far less. */
  async function shrink(file) {
    const src = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => imageOf(file)); // some formats only open as an image
    const w = src.naturalWidth ?? src.width, h = src.naturalHeight ?? src.height, k = Math.min(1, PHOTO_EDGE / Math.max(w, h));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }), pen = canvas.getContext('2d');
    pen.fillStyle = '#d9e2ee'; pen.fillRect(0, 0, canvas.width, canvas.height); // JPEG has no transparency
    pen.drawImage(src, 0, 0, canvas.width, canvas.height);
    src.close ? src.close() : dropImage(src);
    const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.85));
    if (!blob) throw new Error('The photo could not be encoded');
    return blob;
  }
  async function choosePhoto(file) {
    photoTurn++; photoBusy = true; lookNote = 'Getting the photo ready…'; lookUi();
    let img, failed = "That file couldn't be opened as a photo. Try a JPEG or PNG. Nothing changed.";
    try {
      const blob = await shrink(file);
      img = await imageOf(blob);
      failed = "This browser couldn't store the photo. Private browsing or full storage can block it. Nothing changed.";
      const kept = { type: blob.type, bytes: await blob.arrayBuffer() }; // Safari's private windows refuse a Blob here, but take its bytes
      await photoDb('readwrite', s => s.put(kept, 'photo'));
      showPhoto(img); look.hasPhoto = true; lookNote = ''; saveLook();
    } catch { if (img) dropImage(img); lookNote = failed; }
    photoBusy = false; lookUi();
  }
  async function removePhoto() {
    photoTurn++; photoBusy = true; lookUi();
    try {
      await photoDb('readwrite', s => s.delete('photo'));
      showPhoto(null); look.hasPhoto = false; lookNote = ''; saveLook();
    } catch { lookNote = "The photo couldn't be removed. Try again."; }
    photoBusy = false; lookUi(); $('#look [data-act=photo]')?.focus();
  }
  async function loadPhoto() {
    const turn = ++photoTurn;
    if (!look.hasPhoto) return showPhoto(null);
    try {
      const kept = await photoDb('readonly', s => s.get('photo')), img = kept && await imageOf(new Blob([kept.bytes], { type: kept.type }));
      if (turn !== photoTurn) { if (img) dropImage(img); return; } // chosen or removed meanwhile
      showPhoto(img);
      if (!img) { look.hasPhoto = false; saveLook(); } // the browser cleared it
    } catch { if (turn === photoTurn) lookNote = "Your saved photo couldn't be loaded. Reopen the app, or choose it again."; }
    lookUi();
  }

  /* ---------- state: everything loaded or imported passes through normalize ---------- */
  const validDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && dayKey(fromKey(v)) === v;

  function normLift(l) {
    l = l && typeof l === 'object' ? l : {};
    const sets = int(l.sets, 1, 20) ?? 1;
    const done = Array.isArray(l.done) ? l.done : [];
    return {
      name: text(l.name, 80) || 'Lift', sets, reps: text(l.reps, 12) || '1', load: num(l.load, 0, 2000),
      unit: UNITS.includes(l.unit) ? l.unit : '%', zone: ZK.includes(l.zone) ? l.zone : null,
      rpe: num(l.rpe, 1, 10), cue: text(l.cue, 600), missedReps: int(l.missedReps, 0, 99),
      done: Array.from({ length: sets }, (_, i) => done[i] === true),
    };
  }
  const planOf = id => PLAN.sessions.find(p => p.id === id);
  function normWorkout(w) {
    if (!w || typeof w !== 'object') return null;
    let status = STATUSES.includes(w.status) ? w.status : 'scheduled';
    const startedAt = status === 'live' ? num(w.startedAt, 0, Date.now()) : null;
    if (status === 'live' && startedAt === null) status = 'scheduled';
    const id = text(w.id, 40) || uid();
    return {
      id, title: text(w.title, 100) || 'Workout', date: validDay(w.date) ? w.date : planOf(id) ? null : dayKey(), // plan sessions have no date until lifted, weeks 1 to 3 never
      duration: int(w.duration, 0, 600), lifts: Array.isArray(w.lifts) ? w.lifts.slice(0, 20).map(normLift) : [],
      notes: text(w.notes, 4000), status, startedAt, accMs: num(w.accMs, 0, 1e9) ?? 0,
      zones: Object.fromEntries(ZK.map(z => [z, int(w.zones?.[z], 0, 600)])),
      meps: int(w.meps, 0, 9999), avgHr: int(w.avgHr, 0, 250), peakHr: int(w.peakHr, 0, 250),
      readiness: int(w.readiness, 1, 5), pain: int(w.pain, 0, 10), sample: w.sample === true,
      warm: [...new Set((Array.isArray(w.warm) ? w.warm : []).map(k => text(k, 160)).filter(Boolean))].slice(0, 40), // warm-up items checked off, by name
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
    let workouts = unique(s.workouts.map(normWorkout)), todayId = text(s.todayId, 40) || null;
    if (s.v !== 2) {
      workouts = workouts.filter(w => !untouchedSample(w));
      for (const l of workouts.flatMap(w => w.lifts)) if (l.unit === '%') l.unit = maxFor(l.name);
      if (!workouts.some(w => w.id === todayId && !w.sample)) todayId = null;
    }
    return {
      v: 2, todayId, workouts, entries: unique(s.entries.map(normEntry)),
      maxes: Object.fromEntries(MK.map(k => [k, validMax(s.maxes?.[k]) ?? PLAN.maxes[k]])),
      goals: { in: int(s.goals?.in, 1, 20000) ?? 2600, out: int(s.goals?.out, 1, 20000) ?? 2800, min: int(s.goals?.min, 1, 1440) ?? 60 },
    };
  }

  const validMax = v => { const n = num(v); return n !== null && n >= 45 && n <= 1500 ? Math.round(n) : null; };

  /* Version 1 shipped with made-up sample workouts. One that still looks as it was seeded is dropped; anything logged on is kept. */
  const SEEDED = new Set([
    'scheduled 0 0,0,0,0,0 0 0 0 none ',
    'completed 0 14,22,26,13,2 196 124 164 all First week back at volume. Kept rests honest.',
    'completed 0 12,24,23,11,3 185 122 168 all ',
    'completed 0 15,21,22,9,0 159 119 157 all Speed under the bar improving.',
    'completed 0 13,25,30,16,4 233 128 171 all One miss forward at 78%, fixed by staying over the bar.',
    'completed 0 11,18,24,14,3 187 127 169 all ',
    'completed 0 16,20,19,8,0 145 116 154 all Positions held at 100%.',
  ]);
  function untouchedSample(w) {
    const done = w.lifts.flatMap(l => l.done), ticks = done.every(Boolean) ? 'all' : done.some(Boolean) ? 'some' : 'none';
    return w.sample && SEEDED.has([w.status, w.accMs, ZK.map(z => w.zones[z] || 0), w.meps || 0, w.avgHr || 0, w.peakHr || 0, ticks, w.notes].join(' '));
  }

  /** The plan is fixed data. State holds a copy of a session only once it changes. */
  const planDefaults = new Map(PLAN.sessions.map(p => [p.id, normWorkout({ ...p, title: `Week ${p.week} Day ${p.day}` })]));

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
  S ??= normalize({ v: 2, workouts: [], entries: [] });

  /* ---------- domain ---------- */
  const byId = id => S.workouts.find(w => w.id === id) ?? planDefaults.get(id);
  const saved = id => S.workouts.some(w => w.id === id);
  /** The stored workout, copied out of the plan the first time it is changed. */
  function own(id) {
    if (!saved(id) && planDefaults.has(id)) S.workouts.push(structuredClone(planDefaults.get(id)));
    return byId(id);
  }
  /** Logging on an open plan session dates it, so this week's totals count it. */
  function log(id) { const w = own(id); if (planOf(id) && undone(w)) w.date = dayKey(); return w; }
  const planSessions = () => PLAN.sessions.map(p => byId(p.id));
  const all = () => [...S.workouts.filter(w => !planOf(w.id)), ...planSessions()];
  const elapsed = w => w.accMs + (w.status === 'live' ? Math.max(0, Date.now() - w.startedAt) : 0);
  const setCount = w => ({ done: sum(w.lifts, l => l.done.filter(Boolean).length), total: sum(w.lifts, l => l.sets) });
  const zoneMin = w => sum(ZK, z => w.zones[z]);
  const trained = w => (elapsed(w) >= 60000 ? Math.round(elapsed(w) / 60000) : zoneMin(w) || (w.status === 'completed' ? w.duration || 0 : 0));
  /** Working weight in lb, rounded like the spreadsheet: MROUND(percent x full max, 5). */
  const target = l => (l.load === null ? null : l.unit === 'lb' ? l.load : MAXES[l.unit] ? Math.floor(l.load * S.maxes[l.unit] / 500 + 0.5 + 1e-9) * 5 : null);
  const weight = l => (target(l) !== null ? `${target(l)} lb` : l.unit === 'kg' && l.load !== null ? `${l.load} kg` : '');
  const percent = l => (l.load === null || l.unit === 'kg' || l.unit === 'lb' ? '' : ` @ ${l.load}%`);
  const rx = l => `${esc(`${l.sets}×${l.reps}${percent(l)}`)}${weight(l) ? ` · <b>${weight(l)}</b>` : ''}`;
  /** Ramp rows carry one weight per set in their cue, such as "70%×3, 80%×2". Older saved copies have an x. */
  const ramp = l => (l.cue.match(/\d+%[x×]\d+/g) || []).map(m => { const [load, reps] = m.split(/%[x×]/); return `${weight({ ...l, load: Number(load) })} ×${reps}`; }).join(', ');
  /** Plates for one side of a 45 lb bar, heaviest first. */
  function platesFor(lb) {
    let rest = (lb - 45) / 2;
    const plates = [];
    for (const p of [45, 35, 25, 10, 5, 2.5]) while (rest >= p) { plates.push(p); rest -= p; }
    return plates.length ? `Each side ${plates.join(' + ')}` : 'Empty bar';
  }
  function perSide(l) {
    const lb = target(l);
    return ramp(l) || !MAXES[l.unit] || lb === null || lb < 45 ? '' : platesFor(lb);
  }
  /** Warm-up sets for a percentage lift: the plan's ladder for its working percentage, below the working weight. A range such as "82–85%" uses its low end. */
  function rampSets(l) {
    if (l.load === null || !MAXES[l.unit]) return null;
    const at = load => target({ ...l, load }), ladder = PLAN.warmups.ladders.find(x => !x.under || l.load < x.under);
    const working = Math.min(...(l.cue.match(/\d+(?=%[x×]\d)/g) || [l.load]).map(p => at(Number(p)))); // a ramp row starts at its lightest set
    const sets = [];
    let dropped = false;
    for (const step of ladder.steps) {
      const [label, reps] = step.split(' ×'), lb = label === 'bar' ? 45 : Math.max(45, at(parseInt(label.replace('~', ''), 10)));
      if (lb >= working) dropped = true;
      else if (lb > (sets.at(-1)?.lb ?? 0)) sets.push({ lb, reps, label: label === 'bar' ? '' : label, plates: platesFor(lb) });
    }
    return { sets, dropped, note: ladder.note ?? '', working };
  }
  const effort = l => l.zone || (l.rpe === null ? 'gray' : l.rpe <= 5.5 ? 'blue' : l.rpe <= 7 ? 'green' : l.rpe <= 8 ? 'yellow' : 'red');
  const effortText = l => [l.rpe !== null && `RPE ${l.rpe}`, l.zone && `${ZONES[l.zone][0]} zone, ${ZONES[l.zone][1]} max HR`].filter(Boolean).join(', ');

  const undone = w => w.status !== 'completed';
  const optional = w => planOf(w.id)?.optional === true;
  /** The furthest week with a finished core session is the current one. Optional sessions are never suggested. */
  function nextPlanSession() {
    const list = planSessions().filter(w => !optional(w)), week = Math.max(...list.filter(w => !undone(w)).map(w => planOf(w.id).week));
    const at = test => list.find(w => undone(w) && test(planOf(w.id).week));
    return at(n => n === week) ?? at(n => n > week) ?? null;
  }
  const currentWeek = () => planOf(nextPlanSession()?.id)?.week ?? PLAN.weeks.length;
  function todayWorkout() {
    const t = dayKey(), picked = byId(S.todayId), open = all().filter(undone), live = open.find(w => w.status === 'live');
    if (live) return live;
    if (picked && undone(picked) && (planOf(picked.id) || picked.date === t)) return picked;
    return open.find(w => w.date === t && !w.sample && !planOf(w.id)) ?? nextPlanSession();
  }
  /** The open optional session to offer next to the hero: this week's, or last week's until this week has started. */
  function optionalSession() {
    const hero = todayWorkout(), week = planOf(hero?.id)?.week ?? currentWeek(), list = planSessions();
    const begun = n => list.some(w => planOf(w.id).week === n && !undone(w));
    const at = n => list.find(w => optional(w) && planOf(w.id).week === n && undone(w) && w !== hero);
    return (!begun(week) && begun(week - 1) && at(week - 1)) || at(week);
  }
  function dayTotals(day) {
    const e = S.entries.filter(x => x.day === day);
    return { in: sum(e, x => x.type === 'meal' && x.kcal), out: sum(e, x => x.type === 'burn' && x.kcal) };
  }
  const stopClock = w => { w.accMs = elapsed(w); w.startedAt = null; };
  /** Only one session runs at a time. Returns true if another one had to be paused. */
  function pauseOthers(w) {
    const live = S.workouts.filter(o => o !== w && o.status === 'live');
    for (const o of live) { stopClock(o); o.status = 'scheduled'; }
    return live.length > 0;
  }
  function startClock(w) {
    pauseOthers(w);
    if (w.status === 'scheduled') { w.date = dayKey(); S.todayId = w.id; }
    w.status = 'live'; w.startedAt = Date.now();
    save(); render();
  }
  /** Puts back what a stop or a reset changed. A clock that was running goes on as if it never stopped. */
  function restore(id, before) {
    const w = own(id);
    if (before.status === 'live') pauseOthers(w);
    Object.assign(w, before); save(); render();
  }
  const clockState = ({ status, date, startedAt, accMs }) => ({ status, date, startedAt, accMs });
  function finishSession(w) {
    const before = clockState(w);
    stopClock(w); w.status = 'completed'; w.date ??= dayKey();
    save(); render();
    const next = planOf(w.id) && nextPlanSession();
    toast(next ? `Done. Next: ${next.title}` : 'Session done', 'Undo', () => restore(w.id, before));
  }
  function resetTimer(w) {
    const before = clockState(w);
    if (w.status === 'live') w.status = 'scheduled';
    w.startedAt = null; w.accMs = 0;
    save(); render(); toast('Timer reset', 'Undo', () => restore(w.id, before));
  }
  function makeToday(w) {
    if (w.status === 'completed') {
      w = normWorkout({ ...structuredClone(w), id: uid(), status: 'scheduled', accMs: 0, zones: {}, meps: null, avgHr: null, peakHr: null, readiness: null, pain: null, notes: '', sample: false, warm: [],
        lifts: w.lifts.map(l => ({ ...l, done: [], missedReps: null })) });
      S.workouts.push(w);
    }
    if (!planOf(w.id)) w.date = dayKey();
    S.todayId = w.id;
    const paused = pauseOthers(w);
    save(); go('#/today'); toast(`Set as today's workout${paused ? '. Your live session is paused.' : ''}`);
  }
  function setMaxes(next, msg) {
    const prev = S.maxes;
    S.maxes = { ...next }; save(); render();
    toast(msg, 'Undo', () => { S.maxes = prev; save(); render(); });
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

  const badge = w => (planOf(w.id) ? `<span class="badge${optional(w) ? ' optional' : ''}">${optional(w) ? 'Optional' : 'Core'}</span>` : '');
  /** Plan sessions belong to a rotation, so their dates never name a weekday. */
  const sessionDate = (w, o) => fmtDate(w.date, planOf(w.id) ? { month: o?.month ?? 'short', day: 'numeric' } : o);

  /* The session: a clock pinned to the top, then the warm-up, the lifts, the accessory circuit and the finisher. Today and Workout Detail share it. */
  /** How wide the digits are, in em. The clock sizes itself to the room beside its button. */
  const clockEms = s => (s.length - s.split(':').length + 1) * 0.63 + (s.split(':').length - 1) * 0.3;
  function clockPanel(w) {
    const live = w.status === 'live', time = clock(elapsed(w)), state = live ? 'Running' : w.status === 'completed' ? 'Finished' : w.accMs ? 'Paused' : 'Ready to lift';
    return `<div class="clock" data-w="${esc(w.id)}"><div><p class="clock-state">${live ? '<span class="dot"></span>' : ''}${state}</p>
      <div class="clock-time num" role="timer" aria-label="Session clock" data-timer="${esc(w.id)}" style="--ems:${clockEms(time)}">${time}</div></div>
      <button class="btn primary" data-act="clock" data-fk="clock">${live ? 'Finish' : 'Start'}</button></div>`;
  }

  /** The warm-up as [part, hint, items], each item as [key, dose, cue]. The primer comes before the complex, as the plan's intro says. */
  function warmParts(plan) {
    const t = PLAN.warmups?.templates[plan?.warmupCode];
    if (!t) return [];
    const { primer, trim } = PLAN.warmups, parts = [];
    for (const [part, ...item] of t.steps) {
      if (parts.at(-1)?.[0] !== part) parts.push([part, part === 'Barbell complex' && t.ladders && plan.week >= 8 && plan.week <= 13 ? trim : '', []]);
      parts.at(-1)[2].push(item);
    }
    const at = parts.findIndex(p => p[0] === 'Barbell complex');
    parts.splice(at < 0 ? parts.length : at, 0, ['Tendon & joint primer', `${primer.time}, ${primer.when}`, primer.items.map(i => [i])]);
    return parts;
  }
  const warmKeys = w => warmParts(planOf(w.id)).flatMap(p => p[2].map(i => i[0]));
  const warmDone = w => warmKeys(w).every(k => w.warm.includes(k));
  const warmShown = new Map(); // session id: folded or unfolded by hand
  const warmOpen = w => warmShown.get(w.id) ?? (undone(w) && !warmDone(w));
  function warmPanel(w, full) {
    const plan = planOf(w.id), parts = warmParts(plan);
    if (!parts.length) return '';
    const open = warmOpen(w), done = warmDone(w), t = PLAN.warmups.templates[plan.warmupCode];
    let n = 0;
    return `<section class="card warm" data-w="${esc(w.id)}" aria-label="Warm-up">
      <div class="warm-head"><h3 class="card-title">${done ? `${TICK}Warm-up done` : 'Warm-up'}</h3>
        <button class="fold" data-act="warm-fold" data-fk="warm-fold" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} warm-up">${CHEV}</button></div>
      ${open ? `<div class="warm-sub"><p class="hint">${esc(plan.warmup)}</p><button class="btn" data-act="warm-all" data-fk="warm-all">${done ? 'Clear all' : 'Mark all done'}</button></div>
      ${full && t.ladders ? `<p class="hint">${esc(PLAN.warmups.intro)}</p>` : ''}
      ${parts.map(([part, hint, items]) => `<h4>${esc(part)}</h4>${hint ? `<p class="hint">${esc(hint)}</p>` : ''}
        <ul class="checks">${items.map(([key, dose, cue]) => `<li><button class="check" role="checkbox" aria-checked="${w.warm.includes(key)}" aria-label="${esc(key)}" data-act="warm" data-k="${esc(key)}" data-fk="warm-${n++}">
          <span class="box">${TICK}</span><span class="name">${esc(key)}</span>${dose || cue ? `<span class="hint">${dose ? `<b class="num">${esc(dose)}</b> ` : ''}${esc(cue)}</span>` : ''}</button></li>`).join('')}</ul>`).join('')}
      ${t.note ? `<p class="hint warm-note">${esc(t.note)}</p>` : ''}` : ''}</section>`;
  }

  const rampOpen = new Set(); // `${session id}-${lift}` whose warm-up sets are unfolded
  function rampPeek(w, l, i, full) {
    const r = PLAN.warmups && rampSets(l);
    if (!r) return '';
    const open = rampOpen.has(`${w.id}-${i}`), name = esc(`${l.name} warm-up sets`), test = planOf(w.id)?.warmupCode === 'WU-T';
    return `<button class="peek" data-act="ramp" data-i="${i}" data-fk="ramp-${i}" aria-expanded="${open}" aria-controls="ramp-${i}" aria-label="${name}">Warm-up sets${CHEV}</button>
      ${open ? `<div class="ramp-box" id="ramp-${i}">${r.sets.length ? `<ul class="ramp num" aria-label="${name}">${r.sets.map(s => `<li><b>${s.lb} lb</b> <span>×${s.reps}</span> <span>${esc(s.label)}</span> <span>${s.plates}</span></li>`).join('')}</ul>` : '<p class="hint">The bar is your working weight. No ramp needed.</p>'}
        ${[r.sets.length && r.dropped && `Left out: steps at or above the ${r.working} lb working weight.`, r.note, full && r.sets.length > 1 && PLAN.warmups.rest, test && 'Test day: the ramp singles are already listed as lifts. Use this only if you need more.'].filter(Boolean).map(h => `<p class="hint">${esc(h)}</p>`).join('')}</div>` : ''}`;
  }
  const setPlate = (w, l, i, d, j) => `<button class="plate num ${popped === `${w.id}-${i}-${j}` ? 'pop' : ''}" role="checkbox" aria-checked="${d}"
    aria-label="${esc(l.name)} set ${j + 1}" data-act="set" data-i="${i}" data-j="${j}" data-fk="set-${i}-${j}">${d ? TICK : j + 1}</button>`;
  const missedField = (l, i) => `<label class="missed"><span>Missed reps</span><input class="num" type="number" inputmode="numeric" min="0" max="99" data-miss="${i}" value="${l.missedReps ?? ''}" placeholder="0" aria-label="${esc(l.name)} missed reps"></label>`;
  const effortTag = l => (effortText(l) ? `<span class="zone">${effortText(l)}</span>` : '');
  function liftRow(w, [l, i], full) {
    return `<div class="lift z-${effort(l)}"><h3>${esc(l.name)}</h3>
      <div class="lift-top"><span class="rx num">${rx(l)}</span>${effortTag(l)}</div>
      ${ramp(l) ? `<p class="hint num">${ramp(l)}</p>` : ''}
      ${full && perSide(l) ? `<p class="hint num">${perSide(l)}</p>` : ''}${full && l.cue ? `<p class="hint">${esc(l.cue)}</p>` : ''}
      ${rampPeek(w, l, i, full)}
      <div class="plates">${l.done.map((d, j) => setPlate(w, l, i, d, j)).join('')}
        ${l.sets > 1 ? `<button class="all" data-act="all" data-i="${i}" data-fk="all-${i}" aria-label="${l.done.every(Boolean) ? 'Clear' : 'Check'} all ${esc(l.name)} sets">${l.done.every(Boolean) ? 'Clear' : 'All'}</button>` : ''}
      </div>${full ? missedField(l, i) : ''}</div>`;
  }

  /** Lifts with a load, accessories for the circuit, and conditioning to finish. Each as [lift, its place in the workout]. */
  function split(w) {
    const main = [], circuit = [], finisher = [];
    w.lifts.forEach((l, i) => (l.load !== null ? main : /\bconditioning\b|\bzone 2\b/i.test(l.name) ? finisher : circuit).push([l, i]));
    return { main, circuit, finisher };
  }
  /** Round r is set r of every accessory that has one, so old per-set ticks need no conversion. */
  const inRound = (w, r) => split(w).circuit.map(([l]) => l).filter(l => l.sets > r);
  const repsText = l => (/^[\d–-]+$/.test(l.reps) ? `${l.reps} rep${l.reps === '1' ? '' : 's'}` : l.reps);
  function circuitPanel(w, circuit, full) {
    const rounds = Array.from({ length: Math.max(...circuit.map(([l]) => l.sets)) }, (_, r) => inRound(w, r)), next = rounds.findIndex((ls, r) => !ls.every(l => l.done[r]));
    return `<section class="card" data-w="${esc(w.id)}" aria-label="Accessory circuit"><h3 class="card-title">Accessory circuit</h3>
      <p class="hint">${plural(rounds.length, 'round')}${circuit.length > 1 ? ', moves back to back. Tap a round when it is done.' : '. Tap a round when it is done.'}</p>
      <div class="rounds">${rounds.map((ls, r) => {
        const n = ls.filter(l => l.done[r]).length, all = n === ls.length;
        return `<button class="round ${r === next ? 'next' : ''}" role="checkbox" aria-checked="${all ? 'true' : n ? 'mixed' : 'false'}" data-act="round" data-r="${r}" data-fk="round-${r}" aria-label="${esc(`Round ${r + 1}: ${ls.map(l => `${l.name} ${repsText(l)}`).join(', ')}`)}">
          <span class="plate num ${popped === `${w.id}-r${r}` ? 'pop' : ''}">${all ? TICK : r + 1}</span>
          <span class="moves"><b>Round ${r + 1}</b>${ls.map(l => `<span class="move"><span class="num">${esc(repsText(l))}</span><span>${esc(l.name)}${l.done[r] && !all ? TICK : ''}</span></span>`).join('')}</span></button>`;
      }).join('')}</div>
      ${full ? circuit.map(([l, i]) => `<div class="lift z-${effort(l)}"><h4>${esc(l.name)}</h4><div class="lift-top"><span class="rx num">${rx(l)}</span>${effortTag(l)}</div>${l.cue ? `<p class="hint">${esc(l.cue)}</p>` : ''}${missedField(l, i)}</div>`).join('') : ''}</section>`;
  }
  const finisherPanel = (w, finisher, full) => `<section class="card" data-w="${esc(w.id)}" aria-label="Finisher">${finisher.map(([l, i]) => `<div class="finisher z-${effort(l)}">
    <div class="plates">${l.done.map((d, j) => setPlate(w, l, i, d, j)).join('')}</div><div class="body"><p class="label">Finisher</p><h3>${esc(l.name)}</h3>${effortTag(l)}${full && l.cue ? `<p class="hint">${esc(l.cue)}</p>` : ''}</div><b class="num">${esc(repsText(l))}</b></div>`).join('')}</section>`;
  function sessionPanels(w, full) {
    const { main, circuit, finisher } = split(w);
    return `${clockPanel(w)}${warmPanel(w, full)}
      ${main.length || !w.lifts.length ? `<section class="card" data-w="${esc(w.id)}" aria-label="Lifts">${main.map(x => liftRow(w, x, full)).join('') || '<p class="muted">No lifts yet. Tap Edit to add some.</p>'}</section>` : ''}
      ${circuit.length ? circuitPanel(w, circuit, full) : ''}${finisher.length ? finisherPanel(w, finisher, full) : ''}`;
  }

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
    const w = todayWorkout(), t = dayKey(), plan = w && planOf(w.id), extra = optionalSession();
    const finished = all().filter(x => x.date === t && !undone(x));
    const next = S.workouts.filter(x => !planOf(x.id) && x.date > t && x.status === 'scheduled').sort((a, b) => a.date.localeCompare(b.date))[0];
    return `<header class="top"><div><h1>Today</h1><p class="date">${fmtDate(t, { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
      <a class="icon-btn" href="#/settings" aria-label="Settings and backup"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg></a></header>
    ${finished.length ? `<section class="card list" aria-label="Done today">${finished.map(x => `<a class="item done-row" href="#/workout/${encodeURIComponent(x.id)}">${TICK}<span class="body title">${esc(x.title)} done</span><span class="muted">Details</span>${CHEV}</a>`).join('')}</section>` : ''}
    ${w ? `<section aria-label="Today's workout">
      <div class="card session-head"><a class="hero-head" href="${link(w)}"><h2>${esc(w.title)}</h2>${CHEV}</a>
      <p class="meta">${badge(w)} ${[plan && PLAN.weeks[plan.week - 1].block, w.duration && `${w.duration} min planned`, plural(w.lifts.length, plan ? 'exercise' : 'lift'), w.date && w.date < t && w.status === 'live' && `started ${sessionDate(w)}`].filter(Boolean).join(', ')}</p></div>
      ${sessionPanels(w)}
      <div class="row"><button class="btn" data-act="edit-workout" data-id="${esc(w.id)}">Edit</button>
      <a class="btn" href="${link(w)}">Details</a>
      <button class="btn" data-act="new-workout" aria-label="Add new workout">+ New</button></div></section>`
    : `<section class="card stack"><h2>No workout today</h2>
      ${next ? `<p class="muted">Next up ${fmtDate(next.date)}: ${esc(next.title)}</p><button class="btn primary" data-act="make-today" data-id="${esc(next.id)}">Do it today</button>` : '<p class="muted">Add a session to start tracking sets.</p>'}
      <button class="btn" data-act="new-workout">+ New Workout</button></section>`}
    ${extra ? `<section class="card list" aria-label="Optional session"><a class="item" href="${link(extra)}"><div class="body"><div class="title">${esc(extra.title)}</div><div class="sub">${esc(extra.lifts[0]?.name)}</div></div>${badge(extra)}${CHEV}</a></section>` : ''}`;
  }

  const link = w => `#/workout/${encodeURIComponent(w.id)}`;
  function workoutItem(w) {
    const c = setCount(w), late = w.status === 'scheduled' && w.date && w.date < dayKey() && !planOf(w.id);
    const tag = { live: 'Live', completed: `${c.done}/${c.total}`, scheduled: late ? 'Missed' : w === todayWorkout() ? 'Next' : '' }[w.status];
    const plan = planOf(w.id), day = plan && (undone(w) || !w.date) ? `<span>Day</span><b>${plan.day}</b>`
      : `${plan ? '' : `<span>${fmtDate(w.date, { weekday: 'short' })}</span>`}<b class="num">${fromKey(w.date).getDate()}</b><span>${fmtDate(w.date, { month: 'short' })}</span>`;
    const lifts = plan ? w.lifts.filter(l => l.load !== null) : w.lifts;
    return `<a class="item" href="${link(w)}"><div class="day">${day}</div>
      <div class="body"><div class="title">${esc(w.title)}${optional(w) ? ` ${badge(w)}` : ''}</div>${lifts.map(l => `<div class="sub"><span>${esc(l.name.replace(/ \(.*\)/, ''))}</span><b class="num">${weight(l) || esc(`${l.sets}×${l.reps}${percent(l)}`)}</b></div>`).join('')}</div>
      ${tag ? `<span class="tag num ${w.status}">${tag}</span>` : ''}${CHEV}</a>`;
  }
  function viewWorkouts() {
    const t = dayKey(), weekStart = addDays(t, -((fromKey(t).getDay() + 6) % 7)), weekEnd = addDays(weekStart, 6), current = currentWeek();
    const week = all().filter(w => w.date >= weekStart && w.date <= weekEnd);
    const own = S.workouts.filter(w => !planOf(w.id)).sort((a, b) => a.date.localeCompare(b.date));
    const recent = [...own.filter(w => w.date < t), ...planSessions().filter(w => !undone(w)).reverse()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')); // no date sorts last, latest week first
    const group = (title, l) => (l.length ? `<h2 class="section">${title}</h2><section class="card list">${l.map(workoutItem).join('')}</section>` : '');
    return `<header class="top"><h1>Workouts</h1></header>
    <section class="card"><p class="label" style="margin-bottom:8px">This week, ${fmtDate(weekStart, { month: 'short', day: 'numeric' })} to ${fmtDate(weekEnd, { month: 'short', day: 'numeric' })}</p>
      <div class="totals num"><div><b>${week.filter(w => !undone(w)).length}</b><span>Sessions</span></div>
      <div><b>${sum(week, w => setCount(w).done)}</b><span>Sets</span></div>
      <div><b>${n0(sum(week, trained))}</b><span>Minutes</span></div>
      <div><b>${n0(sum(week, w => w.meps))}</b><span>MEPs</span></div></div></section>
    <div class="row"><a class="btn" href="#/plan">Full plan</a><button class="btn primary" data-act="new-workout">+ New Workout</button></div>
    ${group(`Plan week ${current} of ${PLAN.weeks.length}`, planSessions().filter(w => planOf(w.id).week === current))}
    ${group('Today', own.filter(w => w.date === t))}
    ${group('Upcoming', own.filter(w => w.date > t))}
    ${group('Recent', recent)}`;
  }

  function viewPlan(arg) {
    const current = currentWeek(), n = int(arg, 1, PLAN.weeks.length) ?? current, info = PLAN.weeks[n - 1], hero = todayWorkout();
    const sessions = k => planSessions().filter(w => planOf(w.id).week === k), left = k => sessions(k).filter(w => undone(w) && !optional(w)).length;
    const state = k => (!left(k) ? 'completed' : k === current ? 'current' : left(k) < 3 ? 'part done' : 'to do');
    return `<header class="top"><a class="back" href="#/workouts">${BACK}Workouts</a><a class="btn" href="#/settings">Maxes</a></header>
    <nav class="weeks" aria-label="Plan weeks">${PLAN.weeks.map(({ week: k }) => `<a class="num ${state(k).replace(' ', '-')}" href="#/plan/${k}" aria-label="Week ${k}, ${PLAN.weeks[k - 1].block}, ${state(k)}" ${k === n ? 'aria-current="page"' : ''}>${k}${left(k) ? '' : TICK}</a>`).join('')}</nav>
    <div class="top" style="align-items:baseline"><h1>Week ${n}</h1><span class="muted">${3 - left(n)} of 3 core done</span></div>
    <div class="loose"><p class="meta">${esc(info.block)}, ${esc(info.intensity)}<br>${esc(info.focus)}</p>
    ${info.notes ? `<p class="hint week-notes">${esc(info.notes)}</p>` : ''}
    <p class="hint rotation">Rotate A → B → C at your own pace, with no fixed days.${sessions(n).some(optional) ? ' Day D is optional.' : ''}</p></div>
    ${sessions(n).map(w => `<section class="card" aria-label="${esc(w.title)}">
      <a class="hero-head" href="${link(w)}"><h2 style="font-size:20px">Day ${planOf(w.id).day}</h2>${badge(w)}<span class="tag ${w.status}">${undone(w) ? w.status === 'live' ? 'Live' : w === hero ? "Today's workout" : '' : `Completed${w.date ? ` ${sessionDate(w)}` : ''}`}</span>${CHEV}</a>
      <p class="warmup">${esc(planOf(w.id).warmup)}</p>
      <ul class="rows">${w.lifts.map(l => `<li class="${l.load === null ? 'light' : ''}"><span class="name">${esc(l.name)}</span><span class="rx num">${rx(l)}</span>${ramp(l) ? `<span class="hint num">${ramp(l)}</span>` : ''}</li>`).join('')}</ul>
      ${undone(w) && w !== hero ? `<button class="btn wide" data-act="make-today" data-id="${esc(w.id)}">Set as today's workout</button>` : ''}</section>`).join('')}
    <p class="hint loose" style="padding:0 4px">Weights are a percentage of your full max, rounded to the nearest 5 lb.</p>`;
  }

  const numField = (label, f, v, ph = '') => `<label class="field"><span>${label}</span><input type="number" inputmode="numeric" min="0" data-f="${f}" value="${v ?? ''}" placeholder="${ph}"></label>`;

  const choice = (label, f, v, lo, hi, ends) => `<label class="field"><span>${label}</span><select data-f="${f}"><option value="">–</option>${Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map(n =>
    `<option value="${n}" ${n === v ? 'selected' : ''}>${n}${n === lo ? `, ${ends[0]}` : n === hi ? `, ${ends[1]}` : ''}</option>`).join('')}</select></label>`;
  const painNote = w => (w.pain >= 4 ? "Pain is 4 or higher. Consider swapping the movement. If it is sharp, numb, or doesn't clear after the warm-up, consider consulting a clinician." : '');
  /** Copies saved under an earlier plan, or edited, keep their own lifts. */
  const prescription = w => JSON.stringify(w.lifts.map(l => [l.name, l.sets, l.reps, l.load, l.unit, l.rpe]));
  const differs = w => undone(w) && saved(w.id) && planDefaults.has(w.id) && prescription(w) !== prescription(planDefaults.get(w.id));

  function viewWorkout(id) {
    const w = byId(id);
    if (!w) return `<a class="back" href="#/workouts">${BACK}Workouts</a><p class="muted loose" style="margin:32px 0">This workout was deleted.</p>`;
    const isToday = todayWorkout() === w, plan = planOf(id);
    const back = isToday ? ['#/today', 'Today'] : plan ? [`#/plan/${plan.week}`, `Week ${plan.week}`] : ['#/workouts', 'Workouts'];
    return `<header class="top"><a class="back" href="${back[0]}">${BACK}${back[1]}</a>
      <button class="btn" data-act="edit-workout" data-id="${esc(w.id)}">Edit</button></header>
    <section class="card session-head"><h1 style="font-size:25px;line-height:1.15;letter-spacing:-.02em;text-wrap:balance;overflow-wrap:anywhere">${esc(w.title)}</h1>
      <p class="meta">${badge(w)} ${[plan && PLAN.weeks[plan.week - 1].block, w.date && sessionDate(w, { weekday: 'long', month: 'long', day: 'numeric' }), w.duration && `${w.duration} min planned`].filter(Boolean).join(', ')}</p>
      ${plan?.brief ? `<p class="hint">${esc(plan.brief)}</p>` : ''}${differs(w) ? '<p class="notice">This saved session differs from the current plan. Reset to the plan to load the current one.</p>' : ''}</section>
    ${sessionPanels(w, true)}
    <section class="card" data-detail="${esc(w.id)}" aria-label="How you feel"><h2 style="font-size:20px;margin-bottom:10px">How you feel</h2>
      <div class="g2">${choice('Readiness (1–5)', 'readiness', w.readiness, 1, 5, ['low', 'high'])}${choice('Pain (0–10)', 'pain', w.pain, 0, 10, ['none', 'worst'])}</div>
      <p id="pain-note" class="notice" role="status">${painNote(w)}</p></section>
    <section class="card" data-detail="${esc(w.id)}"><label class="field"><span>Session notes</span><textarea data-f="notes" maxlength="4000" placeholder="How did it move?">${esc(w.notes)}</textarea></label></section>
    <div class="stack">${w.accMs || w.status === 'live' ? `<button class="btn" data-act="reset-timer" data-id="${esc(w.id)}">Reset timer</button>` : ''}
      ${isToday ? '' : `<button class="btn primary" data-act="make-today" data-id="${esc(w.id)}">${w.status === 'completed' ? 'Repeat this today' : "Set as today's workout"}</button>`}
      ${plan ? saved(id) ? `<button class="btn danger" data-act="del-workout" data-id="${esc(w.id)}">Reset to the plan</button>` : ''
        : `<button class="btn danger" data-act="del-workout" data-id="${esc(w.id)}">Delete workout</button>`}</div>`;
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
    ${now.length ? `<section class="card list">${now.map(entryRow).join('')}</section>` : '<p class="muted loose" style="padding:0 4px">Nothing logged yet.</p>'}
    ${past.map(k => { const p = dayTotals(k); return `<h2 class="section">${fmtDate(k)} <small class="num">${n0(p.in)} in, ${n0(p.out)} out</small></h2><section class="card list">${list(k).map(entryRow).join('')}</section>`; }).join('')}`;
  }

  const slider = (label, k, ends = '') => `<label class="field slide"><span>${label}<output class="num"></output></span><input type="range" data-look="${k}" min="${SLIDERS[k][0]}" max="${SLIDERS[k][1]}" step="1" aria-label="${label}">${ends}</label>`;
  function viewSettings() {
    const samples = S.workouts.filter(w => w.sample).length;
    return `<a class="back" href="#/today">${BACK}Today</a><header class="top"><h1>Settings</h1></header>
    <form class="card stack" data-form="maxes" aria-label="Maxes" novalidate><h2 style="font-size:20px">Maxes</h2>
      <p class="muted">Plan percentages are of your full max, as in your spreadsheet, not the 90% training max. Weights round to the nearest 5 lb.</p>
      <div class="g2">${MK.map(k => `<label class="field"><span>${esc(MAXES[k])} (lb)</span><input name="${k}" type="number" inputmode="numeric" min="45" max="1500" value="${S.maxes[k]}"></label>`).join('')}</div>
      <button class="btn primary">Save maxes</button>
      ${MK.some(k => S.maxes[k] !== PLAN.maxes[k]) ? `<button type="button" class="btn" data-act="reset-maxes">Reset to ${MK.map(k => PLAN.maxes[k]).join(' / ')}</button>` : ''}</form>
    <section class="card"><h2 style="font-size:20px;margin-bottom:10px">Daily targets</h2>
      <div class="g3" data-goals>${numField('Calories in', 'in', S.goals.in)}${numField('Calories out', 'out', S.goals.out)}${numField('Active min', 'min', S.goals.min)}</div></section>
    <section class="card stack" id="look" aria-label="Background"><h2 style="font-size:20px">Background</h2>
      <div class="row"><button class="btn" data-act="photo"></button><button class="btn danger" data-act="remove-photo">Remove photo</button></div>
      <p class="hint">Stored only on this device. Never uploaded.</p>
      <p class="notice" id="look-note" role="status" hidden></p>
      ${slider('Blur', 'blur')}${slider('Panel opacity', 'opacity')}${slider('Photo position', 'posY', '<span class="ends" aria-hidden="true"><span>Top</span><span>Bottom</span></span>')}
      <button class="btn" data-act="reset-look">Reset sliders</button></section>
    <section class="card stack"><h2 style="font-size:20px">Backup</h2>
      <p class="muted">Everything lives on this device only. Export now and then, and save the file to iCloud Drive.</p>
      <button class="btn primary" data-act="export">Export backup (JSON)</button><button class="btn" data-act="import">Import backup</button></section>
    <section class="card stack"><h2 style="font-size:20px">Data</h2>
      <p class="muted">${plural(S.workouts.length, 'saved workout')}, ${S.entries.length} log entries. The plan itself is built in.</p>
      ${samples ? `<button class="btn" data-act="clear-samples">Remove ${plural(samples, 'old sample workout')}</button>` : ''}
      <button class="btn danger" data-act="reset">Erase everything</button></section>`;
  }

  /* ---------- router ---------- */
  const go = h => { if (location.hash === h) render(); else location.hash = h; };
  let lastRoute = null, renderedDay = dayKey();
  function render() {
    let [, page = 'today', id = ''] = location.hash.split('/');
    try { id = decodeURIComponent(id); } catch { id = ''; }
    const views = { today: viewToday, workouts: viewWorkouts, workout: viewWorkout, plan: viewPlan, log: viewLog, settings: viewSettings };
    if (!Object.hasOwn(views, page)) page = 'today';
    const route = page + '/' + id, fk = document.activeElement?.dataset?.fk;
    if (rec && page !== 'log') stopMic();
    $('#view').innerHTML = views[page](id);
    lookUi();
    popped = null; renderedDay = dayKey();
    const w = page === 'workout' && byId(id);
    const tab = page === 'settings' || (w && w === todayWorkout()) ? 'today' : page === 'workout' || page === 'plan' ? 'workouts' : page;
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
  function openSheet(title, form, body) {
    sheet.innerHTML = `<form data-form="${form}" novalidate><div class="sheet-head"><button type="button" data-act="close">Cancel</button><h2 id="sheet-title" tabindex="-1" autofocus>${title}</h2><button>Save</button><p class="problem" role="alert"></p></div><div class="stack">${body}</div></form>`;
    if (!sheet.open) sheet.showModal();
    sheet.scrollTop = 0;
  }
  /** A toast would sit behind the modal sheet, so say it inside. */
  const problem = msg => { $('.problem', sheet).textContent = msg; };
  function entrySheet({ id, type, ...vals }) {
    editing = { kind: 'entry', type, id };
    openSheet(`Edit ${type}`, 'entry', `
      <label class="field"><span>${type === 'note' ? 'Note' : 'Name'}</span>${type === 'note' ? `<textarea name="text" maxlength="1000">${esc(vals.text)}</textarea>`
        : `<input name="text" maxlength="200" autocomplete="off" value="${esc(vals.text)}" placeholder="${type === 'meal' ? 'Chicken & rice bowl' : 'Lifting session'}">`}</label>
      ${type === 'note' ? '' : `<div class="${type === 'burn' ? 'g2' : ''}"><label class="field"><span>Calories</span><input name="kcal" type="number" inputmode="numeric" min="0" value="${esc(vals.kcal)}" placeholder="kcal"></label>
      ${type === 'burn' ? `<label class="field"><span>Active minutes</span><input name="min" type="number" inputmode="numeric" min="0" value="${esc(vals.min)}" placeholder="min"></label>` : ''}</div>`}`);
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
    const e = S.entries.find(x => x.id === id);
    if (e) { Object.assign(e, normEntry({ ...e, ...data })); save(); render(); }
  }

  function workoutSheet(w) {
    editing = { kind: 'workout', id: w?.id ?? null, draft: w ? structuredClone(w) : {
      title: '', date: dayKey(), duration: 75, notes: '', lifts: [{ name: '', sets: 5, reps: '2', load: 75, unit: '%', zone: 'yellow', rpe: '', done: [] }] } };
    drawWorkoutSheet();
  }
  const draftTarget = l => { const w = weight(normLift(l)); return w ? `Working weight <b>${w}</b>` : ''; };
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
        <label class="field"><span>Unit</span><select data-k="unit">${UNITS.map(u => `<option value="${u}" ${u === l.unit ? 'selected' : ''}>${MAXES[u] ? `% of ${esc(MAXES[u])}` : u === '%' ? '% (no max)' : u}</option>`).join('')}</select></label></div>
        <output class="num" data-target>${draftTarget(l)}</output>
        <div class="g2"><label class="field"><span>Target RPE</span><input data-k="rpe" type="number" inputmode="decimal" step="any" min="1" max="10" value="${esc(l.rpe)}" placeholder="Optional"></label>
        <label class="field"><span>Target zone</span><select data-k="zone"><option value="">None</option>${ZK.map(z => `<option value="${z}" ${z === l.zone ? 'selected' : ''}>${ZONES[z].join(', ')}</option>`).join('')}</select></label></div>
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
    if (!validDay(d.date) && (d.date || !planOf(editing.id))) return problem('Pick a date');
    const title = d.title.trim() || lifts.slice(0, 2).map(l => l.name.trim()).join(' + ');
    // The session may have moved on while the sheet was open, so only take the edited fields.
    const old = editing.id && byId(editing.id);
    const edited = { title, date: d.date, duration: d.duration, notes: d.notes, lifts, sample: false };
    const w = normWorkout(old ? { ...old, ...edited } : edited);
    rampOpen.clear(); // lifts may have moved
    if (old) S.workouts[S.workouts.indexOf(own(old.id))] = w;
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
    if (!confirm(`Replace everything on this device with this backup? It has ${plural(next.workouts.length, 'saved workout')} and ${next.entries.length} log entries.`)) return;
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
  /** A finished warm-up folds away, and the lifts move up under the clock. */
  function checkWarm(el, next) {
    const w = log(el.closest('[data-w]').dataset.w), was = warmDone(w);
    w.warm = next(w);
    const finished = !was && warmDone(w);
    warmShown.set(w.id, !finished);
    save(); render();
    if (finished) { $('.warm').scrollIntoView({ block: 'start' }); $('.fold').focus({ preventScroll: true }); }
  }
  const DOUBLE_TAP_MS = 500;
  let clockTap = -Infinity;
  const ACTIONS = {
    clock(el, e) {
      if (e.timeStamp - clockTap < DOUBLE_TAP_MS) return; // the button has already changed, so a double tap would start and finish at once
      clockTap = e.timeStamp;
      const w = own(el.closest('[data-w]').dataset.w);
      w.status === 'live' ? finishSession(w) : startClock(w);
    },
    set(el) {
      const w = log(el.closest('[data-w]').dataset.w), { i, j } = el.dataset, d = w.lifts[i].done;
      d[j] = !d[j]; popped = d[j] ? `${w.id}-${i}-${j}` : null;
      save(); render();
    },
    all(el) {
      const l = log(el.closest('[data-w]').dataset.w).lifts[el.dataset.i];
      l.done = l.done.map(() => !l.done.every(Boolean));
      save(); render();
    },
    'edit-workout': el => workoutSheet(byId(el.dataset.id)),
    'new-workout': () => workoutSheet(null),
    'make-today': el => makeToday(byId(el.dataset.id)),
    'del-workout'(el) { const plan = planOf(el.dataset.id);
      removeWithUndo('workouts', el.dataset.id, plan ? 'Back to the plan' : 'Workout deleted');
      plan ? render() : go('#/workouts');
    },
    round(el) {
      const w = log(el.closest('[data-w]').dataset.w), r = Number(el.dataset.r), moves = inRound(w, r), to = !moves.every(l => l.done[r]);
      for (const l of moves) l.done[r] = to;
      popped = to ? `${w.id}-r${r}` : null;
      save(); render();
    },
    ramp(el) { const key = `${el.closest('[data-w]').dataset.w}-${el.dataset.i}`; if (!rampOpen.delete(key)) rampOpen.add(key); render(); },
    warm(el) { const { k } = el.dataset; checkWarm(el, w => (w.warm.includes(k) ? w.warm.filter(x => x !== k) : [...w.warm, k])); },
    'warm-all': el => checkWarm(el, w => (warmDone(w) ? [] : warmKeys(w))),
    'warm-fold'(el) { const w = byId(el.closest('[data-w]').dataset.w); warmShown.set(w.id, !warmOpen(w)); render(); },
    'reset-maxes'() { setMaxes(PLAN.maxes, 'Maxes reset'); },
    'reset-timer': el => resetTimer(own(el.dataset.id)),
    'add-lift'() { readWorkoutSheet().lifts.push({ name: '', sets: 3, reps: '3', load: '', unit: '%', zone: null, rpe: '', done: [] }); drawWorkoutSheet(); },
    'rm-lift'(el) { readWorkoutSheet().lifts.splice(el.dataset.i, 1); drawWorkoutSheet(); },
    preset(el) {
      const type = el.dataset.v, p = { meal: MEALS, note: NOTES }[type][el.dataset.i];
      addEntry(type, type === 'note' ? { text: p } : { text: p[0], kcal: p[1] });
    },
    'edit-entry'(el) { entrySheet(S.entries.find(x => x.id === el.dataset.id)); },
    'del-entry'(el) { removeWithUndo('entries', el.dataset.id, 'Entry deleted'); render(); },
    mode(el) { dropMic(); draft.mode = el.dataset.v; if (Speech) micNote = ''; render(); },
    mic: () => (rec ? stopMic() : startMic()),
    close: () => sheet.close(),
    toast() { $('#toast').classList.remove('show'); const f = toastFn; toastFn = null; f?.(); },
    photo: () => $('#photo-file')?.click(),
    'remove-photo': removePhoto,
    'reset-look'() { look = { ...normLook(null), hasPhoto: look.hasPhoto }; lookNote = ''; applyLook(); saveLook(); lookUi(); },
    export: exportBackup,
    import: () => $('#import-file').click(),
    'clear-samples'() {
      const prev = S.workouts;
      S.workouts = prev.filter(w => !w.sample); save(); render();
      toast('Sample workouts removed', 'Undo', () => { S.workouts = prev; save(); render(); });
    },
    reset() {
      if (!confirm('Erase all your workouts, plan progress, maxes, meals and notes on this device? This cannot be undone.')) return;
      S = normalize({ v: 2, workouts: [], entries: [] }); save(); go('#/today'); toast('Everything erased');
    },
  };

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (el) ACTIONS[el.dataset.act]?.(el, e);
    else if (e.target === sheet && editing?.kind === 'entry') sheet.close(); // backdrop tap
  });
  document.addEventListener('submit', e => {
    e.preventDefault();
    const kind = e.target.dataset.form;
    if (kind === 'entry') saveEntry(e.target);
    if (kind === 'workout') saveWorkout();
    if (kind === 'maxes') {
      const next = Object.fromEntries(MK.map(k => [k, validMax(e.target.elements[k].value)]));
      if (Object.values(next).includes(null)) return toast('Enter each max in lb, from 45 to 1500');
      document.activeElement?.blur();
      setMaxes(next, 'Maxes saved. All weights updated.');
    }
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
    if (d.look) { look[d.look] = Number(el.value); lookNote = ''; applyLook(); saveLook(); lookUi(); return; }
    const lift = el.closest('[data-lift]');
    if (lift) {
      const get = k => $(`[data-k=${k}]`, lift);
      if (d.k === 'name' && (MAXES[get('unit').value] || get('unit').value === '%')) get('unit').value = maxFor(el.value);
      $('[data-target]', lift).innerHTML = draftTarget(Object.fromEntries($$('[data-k]', lift).map(i => [i.dataset.k, i.value])));
      return;
    }
    if (d.miss) { log(el.closest('[data-w]').dataset.w).lifts[d.miss].missedReps = int(el.value, 0, 99); save(); return; }
    const box = el.closest('[data-detail]');
    if (box && d.f) {
      const w = log(box.dataset.detail);
      if (!w) return;
      if (d.f === 'notes') w.notes = el.value;
      else w[d.f] = int(el.value, 0, { readiness: 5, pain: 10 }[d.f]);
      save();
      if (d.f === 'pain') $('#pain-note').textContent = painNote(w);
    } else if (el.closest('[data-goals]')) {
      const v = int(el.value, 1, d.f === 'min' ? 1440 : 20000);
      if (v !== null) { S.goals[d.f] = v; save(); }
    }
  });
  $('#import-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importBackup(f); });
  $('#photo-file')?.addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) choosePhoto(f); }); // the previous index.html has no such input

  /* ---------- lifecycle ---------- */
  const busy = () => sheet.open || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  function tick() {
    for (const el of $$('[data-timer]')) {
      const w = byId(el.dataset.timer), time = w && clock(elapsed(w));
      if (time && time !== el.textContent) { el.textContent = time; el.style.setProperty('--ems', clockEms(time)); }
    }
    if (renderedDay !== dayKey() && !busy()) render(); // midnight rollover
  }
  setInterval(tick, 1000);
  addEventListener('pageshow', tick);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  addEventListener('hashchange', () => { if (sheet.open) sheet.close(); render(); });
  addEventListener('storage', e => { if (e.key === LOOK_KEY) { look = loadLook(); applyLook(); lookUi(); loadPhoto(); } });
  addEventListener('storage', e => { if (e.key === KEY && e.newValue) { const n = load(); if (n) { S = n; if (!busy()) render(); } } });
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('./sw.js').catch(() => {});
  render();
  loadPhoto();
  save(); // last, because a failed save shows a toast
};

// A phone still holding the previous index.html would run this file without plan.js.
if (window.BARBELL_PLAN) startApp();
else document.head.append(Object.assign(document.createElement('script'), { src: './plan.js', onload: startApp }));
