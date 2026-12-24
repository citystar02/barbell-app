// Proves the published app meets the brief, in WebKit at iPhone size, by touch only.
// Run: npm run verify
// VERIFY_DIR=<folder> serves another copy of the app and leaves verification/ untouched.
// VERIFY_ONLY=<regex> runs only the checks whose name matches, and leaves verification/ untouched.
// VERIFY_OLD_DIR=<folder> holds the version 1 app (git archive 813bd11 docs). It adds the upgrade check
// and records scripts/v1-state.json from that app again.
// The Pale Glass checks run in WebKit and in Google Chrome. Without Chrome installed its half is skipped.
// Screens over the test photo go to node_modules/.photo-shots/, so neither the photo nor a picture of it can be committed.
import { execFile } from 'node:child_process';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, webkit } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.resolve(process.env.VERIFY_DIR || path.join(ROOT, 'docs'));
const OLD = process.env.VERIFY_OLD_DIR && path.resolve(process.env.VERIFY_OLD_DIR);
const ONLY = new RegExp(process.env.VERIFY_ONLY || '');
const OUT = process.env.VERIFY_DIR || process.env.VERIFY_ONLY ? null : path.join(ROOT, 'verification');
const PHOTO_OUT = path.join(ROOT, 'node_modules/.photo-shots');
const V1_FILE = path.join(ROOT, 'scripts/v1-state.json');
const KEY = 'barbell-tracker:v1';
const BASE = '/repo/';
const HERO = 'Week 4 Day A';
const SETS = 21; // Week 4 Day A: 5 + 3 + 3 + 4, then 2 + 2 + 2 accessory sets
const MORNING = new Date('2026-12-23T10:00:00-08:00').getTime(); // fixed, so weekly totals have one right answer
const CHECK_MS = 120_000;
/** [week, day, exercise, sets, reps, percent, target lb], from the spreadsheet and not from the app. */
const TARGETS = JSON.parse(await readFile(path.join(ROOT, 'scripts/plan-targets.json'), 'utf8'));
const ACCESSORIES = 154; // spreadsheet rows with sets but no percentage
const SESSIONS = 51; // 14 weeks of A, B and C, and Day D in weeks 4 to 12
const CACHE = 'barbell-cache-v5';
const LOOK_KEY = 'barbell-appearance:v1';
const daysOf = week => ['A', 'B', 'C', ...(week >= 4 && week <= 12 ? ['D'] : [])];

/* ---------- output ---------- */
const lines = [];
const say = s => { lines.push(s); console.log(s); };
class Skip extends Error {}

/* ---------- assertions ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };
/** Polls what the user can read until it equals the expected value. */
async function eq(what, read, want, ms = 4000) {
  const end = Date.now() + ms;
  for (let got; ;) {
    try { got = await read(); } catch (e) { got = `unreadable (${e.message.split('\n')[0]})`; }
    if (JSON.stringify(got) === JSON.stringify(want)) return got;
    if (Date.now() > end) throw new Error(`${what}: expected ${JSON.stringify(want)}, saw ${JSON.stringify(got)}`);
    await sleep(60);
  }
}

/* ---------- server: only answers under /repo/, like GitHub Pages ---------- */
const MIME = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png' };
async function serve() {
  const bad = [], site = { root: APP, slow: {} }; // slow: { file name: ms }
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const file = path.join(site.root, decodeURIComponent(pathname.slice(BASE.length)) || 'index.html');
    try {
      if (!pathname.startsWith(BASE) || !file.startsWith(site.root + path.sep)) throw new Error('outside');
      if (site.slow[path.basename(file)]) await sleep(site.slow[path.basename(file)]);
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file).slice(1)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
    } catch { bad.push(`404 ${pathname}`); res.writeHead(404).end(); }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); });
  return Object.assign(site, { url: `http://127.0.0.1:${server.address().port}${BASE}`, bad, stop });
}

/* ---------- one iPhone ---------- */
const problemsOf = page => {
  const seen = [];
  page.on('console', m => m.type() === 'error' && seen.push(`console: ${m.text()}`));
  page.on('pageerror', e => seen.push(`pageerror: ${e.message}`));
  page.on('requestfailed', r => seen.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', r => r.status() >= 400 && seen.push(`${r.status()} ${r.url()}`));
  return seen;
};

async function device(browser, server, { width = 390, colorScheme = 'light', init, initArg, engine, realClock = false, time = MORNING, state } = {}) {
  const ctx = await (engine ?? browser).newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    colorScheme, locale: 'en-US', timezoneId: 'America/Los_Angeles' });
  ctx.setDefaultTimeout(8000);
  if (!realClock) await ctx.clock.install({ time });
  if (state) await ctx.addInitScript(([k, v]) => { if (location.protocol === 'http:' && !localStorage.getItem(k)) localStorage.setItem(k, v); }, [KEY, JSON.stringify(state)]);
  if (init) await ctx.addInitScript(init, initArg);
  const page = await ctx.newPage();
  const problems = problemsOf(page), dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); d.accept().catch(() => {}); });
  const main = page.getByRole('main'), sheet = page.getByRole('dialog');
  const hero = page.getByRole('region', { name: "Today's workout" });
  const d = {
    ctx, page, problems, dialogs, main, sheet, hero,
    open: (hash = '') => page.goto(server.url + hash),
    tab: name => page.getByRole('navigation').getByRole('link', { name, exact: true }).tap(),
    button: (name, root = page) => root.getByRole('button', { name, exact: typeof name === 'string' }),
    status: name => page.getByRole('group', { name: 'Session status' }).getByRole('button', { name, exact: true }).tap(),
    set: (lift, n) => page.getByRole('checkbox', { name: `${lift} set ${n}`, exact: true }),
    stored: () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), KEY),
    session: (week, day) => page.goto(`${server.url}#/workout/plan-w${week}-${day.toLowerCase()}`).then(() => eq('session opened', d.h1, `Week ${week} Day ${day}`)),
    coreDone: async () => (await main.innerText()).match(/\d of 3 core done/)?.[0],
    title: () => hero.getByRole('heading', { level: 2 }).innerText(),
    done: async () => (await main.innerText()).match(/\d+ of \d+ done/)?.[0],
    timer: async () => (await main.innerText()).match(/\d+:\d\d(:\d\d)?/)?.[0],
    /** "Snatch 5×2 @ 82% · 150 lb RPE 7" for a lift shown on screen. The target may be an RPE, a heart-rate zone or both. */
    async lift(name) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = (await main.innerText()).match(new RegExp(`^${esc}\\s*\\n(\\d+×[^\\n]+)(?:\\n\\s*((?:RPE|Gray|Blue|Green|Yellow|Red) [^\\n]*))?`, 'm'));
      return m && [name, m[1], m[2]].filter(Boolean).map(s => s.trim()).join(' ');
    },
    region: name => main.getByRole('region', { name, exact: true }),
    h1: () => main.getByRole('heading', { level: 1 }).innerText(),
    async week(n) { await page.getByRole('navigation', { name: 'Plan weeks' }).getByRole('link', { name: new RegExp(`^Week ${n},`) }).tap(); await eq('week shown', d.h1, `Week ${n}`); },
    async openPlan() { await d.tab('Workouts'); await main.getByRole('link', { name: 'Full plan' }).tap(); await main.getByRole('heading', { level: 1, name: /^Week/ }).waitFor(); },
    async pick(week, day) { await d.openPlan(); await d.week(week); await d.button("Set as today's workout", d.region(`Week ${week} Day ${day}`)).tap(); await eq('picked', d.title, `Week ${week} Day ${day}`); },
    /** The four numbers on Home, as displayed. */
    async home() {
      const t = await page.getByRole('region', { name: 'Calories in and out' }).innerText();
      const n = re => { const m = t.match(re); return m ? Number(m[1].replace(/,/g, '').replace('−', '-')) : null; };
      return { in: n(/Calories In\s+([\d,]+)/), out: n(/Calories Out\s+([\d,]+)/), net: n(/^\s*([−-]?[\d,]+)\s+kcal/), min: n(/Active Minutes\s+([\d,]+)/) };
    },
    async quick(kind, name, kcal, min) {
      await d.button(`+ ${kind}`).tap();
      await sheet.getByLabel('Name').fill(name);
      await sheet.getByLabel('Calories').fill(String(kcal));
      if (min !== undefined) await sheet.getByLabel('Active minutes').fill(String(min));
      await d.button('Add', sheet).tap();
      await sheet.waitFor({ state: 'hidden' });
    },
    async fillLift(n, v) {
      const box = sheet.getByRole('group', { name: `Lift ${n}`, exact: true });
      if (v.name) await box.getByLabel('Lift name').fill(v.name);
      for (const k of ['Sets', 'Reps', 'Load']) if (v[k] !== undefined) await box.getByLabel(k).fill(String(v[k]));
      if (v.unit) await box.getByLabel('Unit').selectOption(v.unit);
      if (v.zone) await box.getByLabel('Target zone').selectOption({ label: await box.locator('option', { hasText: v.zone }).innerText() });
    },
    async save() { await d.button('Save', sheet).tap(); await sheet.waitFor({ state: 'hidden' }); },
    async importFile(name, body) {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), d.button('Import backup').tap()]);
      await chooser.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(body) });
    },
  };
  return d;
}

/* ---------- checks: each gets its own server and contexts ---------- */
const checks = [];
const check = (name, fn) => checks.push({ name, fn });

/* ---------- plan weights ---------- */
/** Nearest 5 lb of the full max, halves up, in whole numbers so there is no float rounding to agree with. */
const nearest5 = (percent, max) => Math.floor((Math.round(percent * 10) * max + 2500) / 5000) * 5;
const liftOf = name => (/deadlift/i.test(name) ? 'deadlift' : /front squat/i.test(name) ? 'front' : /back squat/i.test(name) ? 'back' : /snatch/i.test(name) ? 'snatch' : 'cj');
const MAXES = { snatch: 185, cj: 230, back: 305, front: 255, deadlift: 400 };
const withMaxes = m => TARGETS.map(r => [...r.slice(0, 6), nearest5(r[5], m[liftOf(r[2])])]);
/** Ramp rows also list each step. The percentages are in the spreadsheet's Coach Cue. */
const RAMPS = { 'Back squat: ramp': [[70, 3], [80, 2], [90, 1]] };
const rampLine = (name, m) => RAMPS[name].map(([p, reps]) => `${nearest5(p, m[liftOf(name)])} lb ×${reps}`).join(', ');
const textLines = text => text.split('\n').map(s => s.trim()).filter(Boolean);
/** Every "name, then sets×reps…" pair a person can read, in order. */
const rowsIn = text => textLines(text).flatMap((line, i, all) => (/^\d+×/.test(line) ? [[all[i - 1], line]] : []));
const same = (what, got, want) => ok(JSON.stringify(got) === JSON.stringify(want), `${what}: expected ${JSON.stringify(want)}, saw ${JSON.stringify(got)}`);

/** One session's text against the spreadsheet rows for it. Returns how many weighted and accessory rows it had. */
function sessionMatches(where, text, want, maxes) {
  const rows = rowsIn(text), loaded = rows.filter(r => /[@%]|\b(lb|kg)\b/.test(r[1])), light = rows.filter(r => !loaded.includes(r));
  same(where, loaded, want.map(([, , name, sets, reps, percent, lb]) => [name, `${sets}×${reps} @ ${percent}% · ${lb} lb`]));
  const others = textLines(text).filter(l => /\d\s*(lb|kg)\b/.test(l) && !/^\d+×/.test(l) && !/then jump 5 lb/.test(l)); // the last is coaching text
  same(`${where}, other weights`, others, want.filter(r => RAMPS[r[2]]).map(r => rampLine(r[2], maxes)));
  return { loaded: loaded.length, light: light.length };
}

/** Walks the 14 weeks by touch, and with `details` every Workout Detail too. */
async function planMatches(d, maxes = MAXES, details = false) {
  const rows = withMaxes(maxes), n = { loaded: 0, light: 0, pages: 0, loadedOnDetail: 0, lightOnDetail: 0 };
  await d.openPlan();
  for (let week = 1; week <= 14; week++) {
    await d.week(week);
    const notes = textLines((await d.main.locator('.week-notes').allInnerTexts()).join('\n')); // coaching text, which may name percentages but never a weight
    same(`Week ${week}, weights in the notes`, notes.filter(l => /\d\s*(lb|kg)\b/.test(l)), []);
    const page = textLines(await d.main.innerText()).filter(l => !notes.includes(l)), before = n.loaded; let ramps = 0;
    for (const day of daysOf(week)) {
      const want = rows.filter(r => r[0] === week && r[1] === day), name = `Week ${week} Day ${day}`;
      const got = sessionMatches(`Plan ${name}`, await d.region(name).innerText(), want, maxes);
      n.loaded += got.loaded; n.light += got.light; ramps += want.filter(r => RAMPS[r[2]]).length;
      if (!details) continue;
      await d.region(name).getByRole('link').tap(); await eq('Detail opened', d.h1, name);
      const text = await d.main.innerText(), seen = sessionMatches(`Detail ${name}`, text, want, maxes);
      const plates = textLines(text).filter(l => l.startsWith('Each side ')).map(l => 45 + 2 * l.slice(10).split(' + ').reduce((s, p) => s + Number(p), 0));
      same(`${name}, bar plus plates`, plates, want.filter(r => r[4] !== '3/2/1').map(r => r[6])); // ramp rows list a weight per set instead
      n.pages++; n.loadedOnDetail += seen.loaded; n.lightOnDetail += seen.light;
      await d.page.goBack(); await eq('back on the plan', d.h1, `Week ${week}`);
    }
    // Nothing outside the session cards may carry a weight, except the note on rounding.
    same(`Week ${week}, rows with a percentage`, page.filter(l => l.includes('@')).length, n.loaded - before);
    same(`Week ${week}, lines with a weight`, page.filter(l => /\d\s*(lb|kg)\b/.test(l) && !/nearest 5 lb/.test(l)).length, n.loaded - before + ramps);
  }
  return n;
}

const WEEK4A = ['Snatch from floor 5×2 @ 73% · 135 lb RPE 7', 'Hang snatch (above knee) 3×3 @ 68% · 125 lb RPE 6.5', 'Snatch pull from floor 3×2 @ 86% · 160 lb RPE 7', 'Back squat 4×4 @ 72% · 220 lb RPE 7'];
const heroLifts = async d => { const out = []; for (const s of WEEK4A) out.push(await d.lift(s.split(/ \d+×/)[0])); return out; };

check('1 Today hero shows the planned session', async t => {
  const d = await t.device(); await d.open();
  const title = await eq('title', d.title, HERO);
  await eq('lifts', () => heroLifts(d), WEEK4A);
  return `${title}; ${WEEK4A.join('; ')}`;
});

check('2 Sets tick, move the bar, survive reload, untick', async t => {
  const d = await t.device(); await d.open();
  const bar = d.page.getByRole('progressbar', { name: 'Sets completed' });
  const shot = () => bar.screenshot({ animations: 'disabled' });
  const value = () => bar.getAttribute('aria-valuenow');
  await eq('start', d.done, `0 of ${SETS} done`);
  const empty = await shot();
  await d.set('Snatch from floor', 1).tap(); await eq('one set', d.done, `1 of ${SETS} done`);
  const one = await shot();
  await d.set('Back squat', 3).tap(); await eq('two sets', d.done, `2 of ${SETS} done`); await eq('bar value', value, '2');
  const two = await shot();
  ok(!empty.equals(one) && !one.equals(two), 'the bar looks the same after ticking a set');
  await d.page.reload();
  await eq('after reload', d.done, `2 of ${SETS} done`);
  ok((await shot()).equals(two), 'the bar looks different after reload');
  ok(await d.set('Snatch from floor', 1).isChecked() && await d.set('Back squat', 3).isChecked() && !await d.set('Snatch from floor', 2).isChecked(), 'the wrong sets are ticked after reload');
  await d.set('Snatch from floor', 1).tap(); await d.set('Back squat', 3).tap();
  await eq('unticked', d.done, `0 of ${SETS} done`); await eq('bar value', value, '0');
  await d.page.mouse.move(0, 0);
  ok((await shot()).equals(empty), 'the bar did not return to empty');
  await d.page.reload(); await eq('unticked after reload', d.done, `0 of ${SETS} done`);
  return `0 > 1 > 2 of ${SETS}, reload keeps 2, untick 0, bar redraws each time`;
});

check('3 Live timer counts from its start through a restart, Completed stops it', async t => {
  const real = await t.device({ realClock: true }); await real.open();
  await real.status('Live'); await sleep(2600);
  const ticked = await real.timer();
  ok(['00:01', '00:02', '00:03'].includes(ticked), `on the real clock, 2.6 s after Live the timer read ${ticked}`); // redraws once a second, so it may trail by one

  const d = await t.device(); await d.ctx.clock.pauseAt(MORNING + 60_000); await d.open();
  await d.status('Live'); await eq('at start', d.timer, '00:00');
  await d.ctx.clock.runFor(5000); await eq('after 5 s', d.timer, '00:05');
  await d.page.goto('about:blank'); // app closed
  await d.ctx.clock.fastForward('01:02:00');
  await d.open(); const back = await eq('reopened 1:02:00 later', d.timer, '1:02:05');
  await d.ctx.clock.runFor(10_000); await eq('still counting', d.timer, '1:02:15');
  await d.status('Completed');
  await d.main.getByRole('link', { name: `${HERO} done` }).tap(); await eq('finished session opens', d.h1, HERO); // the hero has moved on
  await d.ctx.clock.fastForward('10:00'); const end = await eq('10 min after Completed', d.timer, '1:02:15');
  await d.page.reload(); await eq('Completed, after reload', d.timer, '1:02:15');
  ok(await d.button('Completed').getAttribute('aria-pressed') === 'true', 'Completed is not selected after reload');
  return `real clock ${ticked} after 2.6 s; reopened at ${back}; stopped at ${end}`;
});

check("4 Edit today's workout and add a new one", async t => {
  const d = await t.device(); await d.open();
  await d.set('Snatch from floor', 1).tap();
  await d.button('Edit', d.hero).tap();
  await d.fillLift(1, { Sets: 6, Load: 84 });
  await d.button('+ Add lift', d.sheet).tap();
  await d.fillLift(8, { name: 'Snatch Pull', Sets: 4, Reps: '3', Load: 95, zone: 'Red' });
  await d.save();
  const edited = async () => [await d.lift('Snatch from floor'), await d.lift('Snatch Pull'), await d.done()];
  const want = ['Snatch from floor 6×2 @ 84% · 155 lb RPE 7', 'Snatch Pull 4×3 @ 95% · 175 lb Red zone, 90–100% max HR', `1 of ${SETS + 5} done`];
  await eq('edited', edited, want); await d.page.reload(); await eq('edited, after reload', edited, want);

  await d.button(/new/i, d.hero).tap();
  await d.sheet.getByLabel('Title').fill('Evening Pulls');
  await d.fillLift(1, { name: 'Clean Pull', Sets: 3, Reps: '2', Load: 100 });
  await d.save(); await d.page.reload();
  const heroNow = await d.title();
  await d.tab('Workouts');
  for (const name of ['Evening Pulls', HERO]) await d.main.getByRole('link', { name }).first().waitFor();
  await d.main.getByRole('link', { name: 'Evening Pulls' }).tap();
  await eq('new workout', () => d.lift('Clean Pull').then(s => s?.replace(/ \w+ zone.*$/, '')), 'Clean Pull 3×2 @ 100% · 230 lb');
  return `${want.join('; ')}; new "Evening Pulls" saved, hero is now "${heroNow}"`;
});

check('5 Workout Detail saves effort, HR, notes and draws the zone bar', async t => {
  const d = await t.device(); await d.open();
  await d.hero.getByRole('link', { name: HERO }).tap();
  const minutes = { Gray: 10, Blue: 20, Green: 30, Yellow: 25, Red: 5 };
  const fields = { ...Object.fromEntries(Object.entries(minutes).map(([z, m]) => [`${z} zone minutes`, m])), MEPs: 245, 'Avg HR': 131, 'Peak HR': 176, 'Session notes': 'Bar path "good" & <fast>' };
  for (const [label, v] of Object.entries(fields)) await d.main.getByLabel(label).fill(String(v));
  const values = async () => { const o = {}; for (const k of Object.keys(fields)) o[k] = await d.main.getByLabel(k).inputValue(); return o; };
  const want = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v)]));
  await d.page.reload(); await eq('after reload', values, want);

  const bar = () => d.main.getByRole('img', { name: /Gray \d+ min/ }).evaluate(el => [...el.children].map(c => {
    const [r, g, b] = getComputedStyle(c).backgroundColor.match(/[\d.]+/g).map(Number), hi = Math.max(r, g, b), lo = Math.min(r, g, b), k = hi - lo;
    const hue = !k ? 0 : (60 * (hi === r ? (g - b) / k : hi === g ? 2 + (b - r) / k : 4 + (r - g) / k) + 360) % 360;
    const name = k < 30 ? 'Gray' : hue < 20 || hue > 340 ? 'Red' : hue < 70 ? 'Yellow' : hue < 170 ? 'Green' : hue < 260 ? 'Blue' : `hue ${hue}`;
    return [name, c.getBoundingClientRect().width];
  }));
  const proportional = async mins => {
    const parts = await bar(), px = parts.reduce((s, p) => s + p[1], 0), total = Object.values(mins).reduce((a, b) => a + b);
    ok(JSON.stringify(parts.map(p => p[0])) === JSON.stringify(Object.keys(mins)), `bar colours are ${parts.map(p => p[0])}`);
    for (const [z, w] of parts) ok(Math.abs(w / px - mins[z] / total) < 0.01, `${z} is ${(w / px * 100).toFixed(1)}% of the bar, expected ${(mins[z] / total * 100).toFixed(1)}%`);
    return parts.map(([z, w]) => `${z} ${(w / px * 100).toFixed(1)}%`).join(' ');
  };
  const drawn = await proportional(minutes);
  await d.main.getByLabel('Red zone minutes').fill('95'); await proportional({ ...minutes, Red: 95 });

  await d.tab('Workouts');
  const past = d.main.locator('h2:has-text("Recent") + section a').first();
  const pastTitle = (await past.innerText()).split('\n').find(s => s.startsWith('Week '));
  await past.tap(); await eq('past workout opens', d.h1, pastTitle);
  return `all 9 fields kept; opened past ${pastTitle}; bar ${drawn} for 10/20/30/25/5 min`;
});

check('6 + Meal and + Burn do exact arithmetic on Home', async t => {
  const d = await t.device(); await d.open();
  await eq('fresh day', d.home, { in: 0, out: 0, net: 0, min: 0 });
  await d.quick('Meal', 'Oats', 640); await eq('meal 640', d.home, { in: 640, out: 0, net: 640, min: 0 });
  await d.quick('Meal', 'Shake', 275); await eq('meal 275', d.home, { in: 915, out: 0, net: 915, min: 0 });
  await d.quick('Burn', 'Lifting', 430, 55); await eq('burn 430/55', d.home, { in: 915, out: 430, net: 485, min: 55 });
  await d.quick('Burn', 'Row', 1120, 25);
  const want = { in: 915, out: 1550, net: -635, min: 80 };
  await eq('burn 1120/25', d.home, want); await d.page.reload(); await eq('after reload', d.home, want);
  return JSON.stringify(want);
});

check('7 Fast log: preset, typed, text calories, notes, delete, undo', async t => {
  const d = await t.device(); await d.open('#/log');
  const field = d.main.getByRole('textbox', { name: 'What did you eat?' });
  const kcalOnHome = async want => { await d.tab('Today'); await eq('Home calories', async () => (await d.home()).in, want); await d.tab('Log'); };
  const chip = d.button(/^Protein shake/).first();
  const preset = Number((await chip.innerText()).match(/\d+$/)[0]);
  await chip.tap(); await kcalOnHome(preset);
  await field.fill('Oatmeal'); await d.main.getByLabel('Calories').fill('505'); await d.button('Log meal').tap(); await kcalOnHome(preset + 505);
  await field.fill('greek salad 410 cal'); await d.button('Log meal').tap(); await kcalOnHome(preset + 915);
  await field.fill('turkey wrap 380'); await d.button('Log meal').tap(); await kcalOnHome(preset + 1295);
  const rows = async () => (await d.main.getByRole('button', { name: /^Delete / }).all()).length;
  const row = name => d.button(`Delete ${name}`);
  for (const name of ['Protein shake', 'Oatmeal', 'greek salad', 'turkey wrap']) await row(name).waitFor();

  await d.button('Training note').tap();
  await d.main.getByRole('textbox', { name: 'Training note' }).fill('Third pull felt late'); await d.button('Save note').tap();
  await row('Third pull felt late').waitFor();
  await d.button('Jerk lockout solid').tap(); await row('Jerk lockout solid').waitFor();
  await eq('entries', rows, 6); await kcalOnHome(preset + 1295);

  await row('Oatmeal').tap(); await eq('after delete', rows, 5); await kcalOnHome(preset + 790);
  await d.button('Undo').tap(); await eq('after undo', rows, 6); await kcalOnHome(preset + 1295);
  await row('greek salad').tap(); await eq('after delete', rows, 5);
  await d.page.reload(); await eq('after reload', rows, 5); await kcalOnHome(preset + 885);
  return `preset ${preset} + 505 + 410 + 380 = ${preset + 1295} on Home; 2 notes; delete, undo, delete, reload = ${preset + 885}`;
});

const stubSpeech = outcome => {
  delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
  if (outcome.remove) return;
  window.webkitSpeechRecognition = class extends EventTarget { // iOS only has the prefixed name
    fire(type, props = {}) { const e = Object.assign(new Event(type), props); this['on' + type]?.(e); this.dispatchEvent(e); }
    start() {
      setTimeout(() => {
        this.fire('start');
        if (outcome.error) this.fire('error', { error: outcome.error });
        else this.fire('result', { resultIndex: 0, results: [Object.assign([{ transcript: outcome.say, confidence: 0.9 }], { isFinal: true })] });
        this.fire('end');
      }, 50);
    }
    stop() {} abort() {}
  };
};
const voiceNote = d => d.main.getByText(/voice|microphone|dictation/i).filter({ visible: true }).first();
const typeAMeal = async d => {
  await d.main.getByRole('textbox', { name: 'What did you eat?' }).fill('rice 200'); await d.button('Log meal').tap();
  await d.tab('Today'); await eq('typed meal', async () => (await d.home()).in, 200);
};

check('8a Voice missing: note shown, typing works', async t => {
  const d = await t.device({ init: stubSpeech, initArg: { remove: true } }); await d.open('#/log');
  ok(await d.page.evaluate(() => !window.SpeechRecognition && !window.webkitSpeechRecognition), 'speech API was not removed');
  const note = await voiceNote(d).innerText(); ok(note.length < 140, `note is ${note.length} characters`);
  await typeAMeal(d); return `"${note}"; typed 200 logged`;
});

check('8b Voice "chicken bowl 650" fills the fields and logs', async t => {
  const d = await t.device({ init: stubSpeech, initArg: { say: 'chicken bowl 650' } }); await d.open('#/log');
  await d.button('Tap to Speak').tap();
  await eq('fields', async () => [await d.main.getByRole('textbox', { name: 'What did you eat?' }).inputValue(), await d.main.getByLabel('Calories').inputValue()], ['chicken bowl', '650']);
  await d.button('Log meal').tap(); await d.button('Delete chicken bowl').waitFor();
  await d.tab('Today'); await eq('Home', async () => (await d.home()).in, 650);
  return 'fields "chicken bowl" / 650, Home 650';
});

check('8c Voice denied: note shown, no crash, typing works', async t => {
  const d = await t.device({ init: stubSpeech, initArg: { error: 'not-allowed' } }); await d.open('#/log');
  await d.button('Tap to Speak').tap();
  const note = await voiceNote(d).innerText();
  await d.button('Tap to Speak').waitFor(); await typeAMeal(d);
  return `"${note}"; typed 200 logged`;
});

check('9 Workouts tab: lists, weekly totals, new, set as today', async t => {
  const d = await t.device(); await d.open('#/workouts');
  const list = name => d.main.locator(`h2:has-text("${name}") + section a`);
  const totals = async () => {
    const s = await d.main.innerText(), n = label => Number(s.match(new RegExp(`([\\d,]+)\\s+${label}`))?.[1].replace(',', ''));
    return { sessions: n('Sessions'), sets: n('Sets'), minutes: n('Minutes'), meps: n('MEPs') };
  };
  await eq('recent: nine sessions from weeks 1 to 3', () => list('Recent').count(), 9);
  // This week is Dec 21 to 27. The finished weeks 1 to 3 have no dates, so nothing counts yet.
  await eq('week at start', totals, { sessions: 0, sets: 0, minutes: 0, meps: 0 });

  await d.tab('Today'); await d.button('Check all Snatch from floor sets').tap(); await d.status('Completed');
  await d.main.getByRole('link', { name: `${HERO} done` }).tap();
  for (const [z, m] of [['Gray', 10], ['Blue', 20], ['Green', 30], ['Yellow', 15], ['Red', 5]]) await d.main.getByLabel(`${z} zone minutes`).fill(String(m));
  await d.main.getByLabel('MEPs').fill('200');
  await d.tab('Workouts'); await eq('week after 5 sets, 80 zone minutes, 200 MEPs', totals, { sessions: 1, sets: 5, minutes: 80, meps: 200 });

  await d.tab('Today'); for (const s of [1, 2, 3]) await d.set('Front squat', s).tap();
  await d.status('Live'); await d.ctx.clock.fastForward('45:00');
  await d.hero.getByRole('link', { name: 'Week 4 Day B' }).tap(); await d.main.getByLabel('MEPs').fill('100'); await d.status('Completed');
  await d.tab('Workouts');
  const week = await eq('week after 3 more sets, 45 min, 100 MEPs', totals, { sessions: 2, sets: 8, minutes: 125, meps: 300 });
  await eq('recent', () => list('Recent').count(), 11);

  for (const [title, date] of [['Light Jerks', '2026-12-27'], ['Heavy Pulls', '2026-12-26']]) {
    await d.button('+ New Workout').tap();
    await d.sheet.getByLabel('Title').fill(title); await d.sheet.getByLabel('Date').fill(date);
    await d.fillLift(1, { name: 'Clean Pull' }); await d.save();
  }
  await d.page.reload();
  const upcoming = () => list('Upcoming').evaluateAll(as => as.map(a => a.innerText.match(/(Heavy|Light) (Jerks|Pulls)/)?.[0]));
  await eq('upcoming, soonest first', upcoming, ['Heavy Pulls', 'Light Jerks']);

  await list('Upcoming').first().tap(); await d.button("Set as today's workout").tap();
  await d.tab('Today'); await eq('hero', d.title, 'Heavy Pulls'); await d.page.reload(); await eq('hero after reload', d.title, 'Heavy Pulls');
  await d.tab('Workouts'); await eq('left in upcoming', upcoming, ['Light Jerks']);
  return `9 then 11 recent, 2 upcoming; week ${JSON.stringify(week)}; hero became "Heavy Pulls"`;
});

const usedApp = async d => { // leaves something in every part of the state
  await d.open(); await d.set('Snatch from floor', 1).tap(); await d.quick('Meal', 'Eggs "over easy" & toast', 420); await d.quick('Burn', 'Walk', 130, 30);
  await d.hero.getByRole('link', { name: HERO }).tap();
  await d.main.getByLabel('Readiness (1–5)').selectOption('4'); await d.main.getByLabel('Pain (0–10)').selectOption('0'); await d.main.getByLabel('Snatch from floor missed reps', { exact: true }).fill('2');
  await d.main.getByLabel('Red zone minutes').fill('7'); await d.main.getByLabel('Session notes').fill('Zürich 💪 line one\nline two');
  await d.open('#/settings');
};

check('10a Export then import into a fresh phone round-trips', async t => {
  const shareStub = () => {
    navigator.canShare = () => true;
    navigator.share = async ({ files }) => { window.shared = await files[0].text(); };
  };
  const noShare = () => { Object.defineProperty(navigator, 'canShare', { value: undefined }); };
  const seen = [];
  for (const [how, init] of [['share sheet', shareStub], ['download', noShare]]) {
    const a = await t.device({ init }); await usedApp(a);
    let json;
    if (how === 'download') {
      const [file] = await Promise.all([a.page.waitForEvent('download'), a.button(/^Export/).tap()]);
      json = await readFile(await file.path(), 'utf8');
    } else { await a.button(/^Export/).tap(); await eq('shared file', () => a.page.evaluate(() => typeof window.shared), 'string'); json = await a.page.evaluate(() => window.shared); }
    const state = await a.stored(), sent = JSON.parse(json), w = sent.workouts.find(x => x.id === 'plan-w4-a');
    same('new fields in the file', [w.readiness, w.pain, w.lifts.map(l => l.missedReps), sent.maxes.deadlift], [4, 0, [2, null, null, null, null, null, null], 400]);
    const b = await t.device(); await b.open('#/settings');
    ok(JSON.stringify(await b.stored()) !== JSON.stringify(state), 'the fresh phone already had this state');
    await b.importFile('backup.json', json);
    await eq('stored state', b.stored, state);
    await b.tab('Today'); await eq('Home', b.home, { in: 420, out: 130, net: 290, min: 30 }); await eq('sets', b.done, `1 of ${SETS} done`);
    await b.page.reload(); await eq('state after reload', b.stored, state);
    seen.push(`${how} ${json.length} bytes`);
  }
  return `${seen.join(', ')}; identical state, Home 420/130/290/30`;
});

check('10b Invalid backups are refused and change nothing', async t => {
  const d = await t.device(); await usedApp(d);
  const before = await d.page.evaluate(k => localStorage.getItem(k), KEY);
  const files = { 'not JSON': 'hello', empty: '', 'other JSON': '{"a":1}', array: '[]', null: 'null', 'wrong types': '{"workouts":{},"entries":"x"}', truncated: before.slice(0, 500) };
  for (const [what, body] of Object.entries(files)) {
    await d.importFile('bad.json', body);
    await d.page.getByRole('status').filter({ hasText: /isn't|not a|invalid|couldn't/i }).waitFor();
    ok(await d.page.evaluate(k => localStorage.getItem(k), KEY) === before, `${what}: stored state changed`);
    await d.ctx.clock.fastForward(10_000); // let the message clear, so the next one is really new
    await d.page.getByRole('status').filter({ hasText: /isn't|not a|invalid|couldn't/i }).waitFor({ state: 'hidden' });
  }
  ok(!d.dialogs.length, `asked to replace data: ${d.dialogs[0]}`);
  await d.tab('Today'); await eq('Home', d.home, { in: 420, out: 130, net: 290, min: 30 });
  return `refused ${Object.keys(files).join(', ')}`;
});

check('10c Hostile backup renders as plain text', async t => {
  const evil = '"\'><img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
  const keep = /^\d{4}-\d\d-\d\d$|^(meal|burn|note|scheduled|live|completed|snatch|plan-w4-b)$/;
  const poison = v => (typeof v === 'string' ? (keep.test(v) ? v : evil) : Array.isArray(v) ? v.map(poison)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, poison(x)])) : v);
  const day = '2026-12-23', ts = MORNING;
  for (const v of [1, 2]) {
    const d = await t.device(); await d.open('#/settings');
    const lift = { name: 'a', sets: 3, reps: 'a', load: evil, unit: 'a', zone: 'a', rpe: evil, cue: 'a', done: [], missedReps: evil };
    const state = { v, todayId: 'w1', goals: { in: evil, out: evil, min: evil }, maxes: { snatch: evil, cj: evil, back: evil, front: evil, deadlift: evil },
      workouts: [{ id: 'w1', title: 'a', date: day, duration: 60, notes: 'a', status: 'scheduled', meps: evil, avgHr: evil, readiness: evil, pain: evil, zones: { gray: evil, red: 5 }, lifts: [lift] },
        { id: 'w2', title: 'a', date: evil, status: evil, lifts: [{ name: 'a', sets: 3, reps: 'a' }] },
        { id: 'plan-w4-b', title: 'a', status: evil, notes: 'a', lifts: [{ ...lift, load: 70, unit: 'snatch' }, lift] }],
      entries: ['meal', 'burn', 'note'].map((type, i) => ({ id: `e${i}`, type, text: 'a', ts, day, kcal: 100, min: 5 })) };
    const hostile = poison(state);
    hostile.todayId = hostile.workouts[0].id; hostile.workouts[1].id = `2${evil}`;
    hostile.entries.forEach((e, i) => { e.id = `${i}${evil}`; });
    await d.importFile('hostile.json', JSON.stringify(hostile));
    const inert = async where => {
      const hit = await d.page.evaluate(() => ({ pwned: window.pwned, tags: document.querySelectorAll('img,main script,dialog script,[onerror]').length }));
      ok(!hit.pwned && !hit.tags, `${where}, v${v}: markup came alive ${JSON.stringify(hit)}`);
    };
    await d.hero.getByRole('heading', { level: 2 }).filter({ hasText: '<img src=x' }).waitFor(); await inert('Today');
    await d.button('Edit', d.hero).tap(); await d.sheet.waitFor(); await inert('editor'); await d.button('Cancel', d.sheet).tap();
    await d.hero.getByRole('link').first().tap(); await d.main.getByLabel('Session notes').waitFor(); await inert('Detail');
    await d.tab('Workouts'); await d.main.getByRole('link').first().waitFor(); await inert('Workouts');
    await d.openPlan(); await d.main.getByText('<img src=x').first().waitFor(); await inert('Plan');
    await d.tab('Log'); await eq('log rows', () => d.main.getByRole('button', { name: /^Delete / }).count(), 3); await inert('Log');
    await d.main.getByRole('button').filter({ hasText: '<img src=x' }).first().tap(); await d.sheet.waitFor(); await inert('entry sheet'); await d.button('Cancel', d.sheet).tap();
    await d.main.getByRole('button', { name: /^Delete / }).first().tap(); await inert('toast');
    await d.open('#/settings'); await inert('Settings');
  }
  return 'v1 and v2 files shown literally on Today, editor, Detail, Workouts, Plan, Log, entry sheet, toast, Settings; 0 injected elements';
});

check('11 Installable on iPhone: manifest, icons, meta, relative paths', async t => {
  const d = await t.device(); await d.open();
  const get = async p => { const r = await fetch(new URL(p, t.server.url)); ok(r.ok, `${p} is ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
  const png = async p => {
    const b = await get(p); ok(b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', `${p} is not a PNG`);
    const size = `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
    const drawn = await d.page.evaluate(async src => { const i = new Image(); i.src = src; await i.decode(); return `${i.naturalWidth}x${i.naturalHeight}`; }, new URL(p, t.server.url).href);
    ok(drawn === size, `${p} header says ${size}, decodes as ${drawn}`);
    return size;
  };
  const head = await d.page.evaluate(() => ({
    links: Object.fromEntries([...document.querySelectorAll('link[rel]')].map(l => [l.rel, l.getAttribute('href')])),
    meta: Object.fromEntries([...document.querySelectorAll('meta[name]')].map(m => [m.name, m.content])),
  }));
  const manifest = JSON.parse(await get(head.links.manifest));
  ok(manifest.name && manifest.display === 'standalone', 'manifest needs a name and display standalone');
  for (const k of ['start_url', 'scope']) ok(manifest[k] && !/^(\/|\w+:)/.test(manifest[k]), `${k} is ${manifest[k]}`);
  const touch = await png(head.links['apple-touch-icon']); ok(touch === '180x180', `apple-touch-icon is ${touch}`);
  for (const i of manifest.icons) { const s = await png(new URL(i.src, new URL(head.links.manifest, t.server.url)).href); ok(s === i.sizes, `${i.src} says ${i.sizes}, is ${s}`); }
  const sizes = manifest.icons.map(i => i.sizes); ok(sizes.includes('192x192') && sizes.includes('512x512'), `icon sizes are ${sizes}`);
  ok(/viewport-fit=cover/.test(head.meta.viewport) && /width=device-width/.test(head.meta.viewport), `viewport is ${head.meta.viewport}`);
  ok(head.meta['apple-mobile-web-app-capable'] === 'yes', 'apple-mobile-web-app-capable missing');
  for (const k of ['apple-mobile-web-app-title', 'apple-mobile-web-app-status-bar-style']) ok(head.meta[k], `${k} missing`);
  const absolute = [];
  for (const [f, re] of [['index.html', /(?:src|href)\s*=\s*["']\/[^"']*/g], ['styles.css', /url\(\s*["']?\/[^)]*/g], ['app.js', /["'`]\/[\w./-]+\.\w+["'`]/g], ['plan.js', /["'`]\/[\w./-]+\.\w+["'`]/g], ['sw.js', /["'`]\/[^"'`]*["'`]/g], ['manifest.json', /"(?:src|start_url|scope|id)"\s*:\s*"\/[^"]*/g]])
    absolute.push(...((await get(f)).toString().match(re) || []).map(m => `${f}: ${m}`));
  ok(!absolute.length, `absolute paths: ${absolute}`);
  return `touch icon ${touch}; manifest icons ${sizes.join(', ')}; start_url ${manifest.start_url}; no absolute paths`;
});

check('12 Bottom tabs navigate and mark the current one', async t => {
  const d = await t.device(); await d.open();
  const nav = d.page.getByRole('navigation'), seen = [];
  const marked = () => nav.getByRole('link').evaluateAll(as => as.filter(a => a.getAttribute('aria-current') === 'page').map(a => a.innerText.trim()));
  const colours = () => nav.getByRole('link').evaluateAll(as => as.map(a => [a.innerText.trim(), getComputedStyle(a).color]));
  for (const [tab, hash] of [['Workouts', '#/workouts'], ['Log', '#/log'], ['Today', '#/today']]) {
    await d.tab(tab); await eq(`${tab} marked`, marked, [tab]);
    await eq('address', () => new URL(d.page.url()).hash, hash);
    const c = await colours(), mine = c.find(x => x[0] === tab)[1];
    ok(c.every(x => x[0] === tab || x[1] !== mine), `${tab} does not look selected`);
    const h1 = await d.main.getByRole('heading', { level: 1 }).innerText(); seen.push(`${tab} > "${h1}"`);
  }
  ok(new Set(seen.map(s => s.split('>')[1])).size === 3, 'tabs do not lead to three different screens');
  return seen.join(', ');
});

check('13 Fits 390 and 320 px, controls at least 44 px tall', async t => {
  const problems = []; let views = 0, controls = 0, shortest = 999;
  for (const width of [390, 320]) {
    const d = await t.device({ width }); await d.open();
    await d.quick('Meal', 'Salmon with roasted potatoes and greens', 12590); await d.quick('Burn', 'Lifting session', 10420, 75);
    await d.set('Snatch from floor', 1).tap(); await d.status('Live'); await d.ctx.clock.fastForward('01:12:33');
    const measure = async where => {
      await d.page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
      const r = await d.page.evaluate(vw => {
        const dialog = document.querySelector('dialog[open]'), roots = dialog ? [dialog] : [document.documentElement, document.body];
        const shown = e => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 0;
        const label = e => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.innerText || e.name || e.className).trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
        const within = (dialog || document.body);
        window.scrollTo(500, window.scrollY); const slid = window.scrollX; window.scrollTo(0, window.scrollY);
        const all = [...within.querySelectorAll('*')].filter(shown);
        const taps = all.filter(e => e.matches('button,a[href],input,select,textarea')).map(e => [label(e), e.getBoundingClientRect().height]);
        return { wide: Math.max(...roots.map(e => e.scrollWidth)), slid, taps,
          out: all.filter(e => { const b = e.getBoundingClientRect(); return b.right > vw + 0.5 || b.left < -0.5; }).map(label) };
      }, width);
      views++; controls += r.taps.length;
      if (r.wide > width || r.slid) problems.push(`${where} at ${width}: content ${r.wide} px wide, slides ${r.slid}`);
      if (r.out.length) problems.push(`${where} at ${width}: past the edge: ${r.out.slice(0, 3)}`);
      for (const [name, h] of r.taps) { shortest = Math.min(shortest, h); if (h < 43.99) problems.push(`${where} at ${width}: ${name} is ${h.toFixed(1)} px tall`); }
    };
    await measure('Today');
    await d.button(/^Show accessory work/).tap(); await measure('Today with accessory work');
    await d.button('Edit', d.hero).tap(); await d.sheet.waitFor(); await measure('editor sheet'); await d.button('Cancel', d.sheet).tap();
    await d.button('+ Burn').tap(); await d.sheet.waitFor(); await measure('burn sheet'); await d.button('Cancel', d.sheet).tap();
    await d.hero.getByRole('link', { name: HERO }).tap(); await d.main.getByLabel('Session notes').waitFor();
    ok((await d.main.innerText()).includes('135 lb'), 'Detail is not a plan session with weights');
    for (const z of ['Gray', 'Blue', 'Green', 'Yellow', 'Red']) await d.main.getByLabel(`${z} zone minutes`).fill('120');
    await d.main.getByLabel('Pain (0–10)').selectOption('6'); await d.main.getByRole('button', { name: /warm-up/ }).tap(); await measure('Detail with the warm-up open');
    await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await measure('Workouts');
    await d.openPlan(); await d.week(4); await measure('Plan week 4'); await d.week(14); await measure('Plan week 14'); await d.week(3); await measure('Plan week 3');
    await d.session(4, 'D'); await d.main.getByRole('button', { name: /hinge prep/ }).tap(); await measure('Detail Day D'); await d.openPlan(); await d.week(14);
    await d.region('Week 14 Day A').getByRole('link').tap(); await d.main.getByLabel('Session notes').waitFor(); await measure('Detail week 14');
    await d.tab('Log'); await d.button('Log meal').waitFor(); await measure('Log meal');
    await d.button('Training note').tap(); await measure('Log note');
    await d.open('#/settings'); await d.button(/^Export/).waitFor(); await d.main.getByLabel(/^Snatch/).fill('195'); await d.button('Save maxes').tap(); await d.button(/^Reset to 185/).waitFor(); await measure('Settings');
  }
  ok(!problems.length, [...new Set(problems)].join(' | '));
  return `${views} views, ${controls} controls, shortest ${shortest.toFixed(1)} px, no sideways scroll`;
});

check('14 New day starts at zero and keeps yesterday', async t => {
  const d = await t.device(); await d.open();
  await d.quick('Meal', 'Late lunch', 700); await d.quick('Burn', 'Late walk', 200, 30);
  const day1 = { in: 700, out: 200, net: 500, min: 30 }, zero = { in: 0, out: 0, net: 0, min: 0 };
  await d.ctx.clock.fastForward('13:58:00'); await eq('23:58, past midnight UTC', d.home, day1);
  await d.ctx.clock.fastForward('04:00'); await eq('00:02, app left open', d.home, zero);
  await d.page.reload(); await eq('00:02, reopened', d.home, zero);
  await d.tab('Log');
  for (const name of ['Late lunch', 'Late walk']) await d.button(`Delete ${name}`).waitFor();
  const heading = await d.main.locator('h2:has(+ section)', { hasText: 'Dec 23' }).innerText();
  ok(/700 in/.test(heading), `yesterday's heading is ${heading}`);
  await d.tab('Today'); await d.quick('Meal', 'Early eggs', 300); await eq('new day adds up alone', d.home, { in: 300, out: 0, net: 300, min: 0 });
  return `700/200 until midnight, then 0/0; Log still shows "${heading.replace(/\s+/g, ' ').replace(/^\w+, /, '')}"`;
});

check('15 Opens offline after one visit', async t => {
  const d = await t.device(); await d.open();
  if (!await d.page.evaluate(() => 'serviceWorker' in navigator)) throw new Skip('this WebKit build has no navigator.serviceWorker');
  const ready = await d.page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(r => r.active.state), new Promise(r => setTimeout(r, 10_000, 'never became ready'))]));
  await eq(`service worker (${ready})`, () => d.page.evaluate(() => navigator.serviceWorker.controller?.state), 'activated');
  ok(!d.problems.length, d.problems.join(' | '));
  await d.set('Snatch from floor', 1).tap();
  await t.server.stop();
  ok(await fetch(t.server.url).then(() => false, () => true), 'the server still answers, so this would prove nothing');
  await d.page.reload(); await eq('offline title', d.title, HERO); await eq('offline sets', d.done, `1 of ${SETS} done`);
  const styled = await d.button('Edit', d.hero).evaluate(e => getComputedStyle(e).borderRadius); ok(styled !== '0px', 'opened offline without its styles');
  await d.set('Snatch from floor', 2).tap(); await d.page.reload(); await eq('offline change kept', d.done, `2 of ${SETS} done`);
  const offline = d.problems.filter(p => !/^request failed|^console: (Failed to load resource|.*(Could not connect|network))/i.test(p)); // the dead server itself
  ok(!offline.length, offline.join(' | ')); d.problems.length = 0;
  return 'server stopped, reloaded twice, sets ticked offline were kept';
});

check('17 Sheet errors are visible and block the save', async t => {
  const d = await t.device(); await d.open();
  // Reads what is painted on top at the message, so text hidden behind the sheet fails.
  const seen = text => d.page.evaluate(want => {
    const el = [...document.querySelectorAll('[role=alert], [role=status]')].find(e => e.textContent.trim() === want);
    if (!el) return 'no message';
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) ? want : 'covered';
  }, text);
  const cases = [['+ Meal', 'Add', 'Add the calories'], ['+ Burn', 'Add', 'Add calories or active minutes'], ['Add new workout', 'Save', 'Name at least one lift']];
  for (const [open, submit, message] of cases) {
    await d.button(open).tap(); await d.button(submit, d.sheet).tap();
    await eq(open, () => seen(message), message);
    await d.button('Cancel', d.sheet).tap(); await d.sheet.waitFor({ state: 'hidden' });
  }
  return cases.map(c => c[2]).join('; ');
});

check('18 Logging while the mic still listens does not refill the form', async t => {
  const d = await t.device({ init: () => {
    const said = { results: [[{ transcript: 'chicken bowl 650' }]] };
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() { setTimeout(() => this.onresult(said), 20); }
      stop() { setTimeout(() => { this.onresult(said); this.onend(); window.lateResult = true; }, 100); }
    };
  } });
  await d.open('#/log'); await d.button('Tap to Speak').tap(); await d.ctx.clock.runFor(30);
  const box = d.main.getByRole('textbox').first();
  await eq('heard', () => box.inputValue(), 'chicken bowl 650');
  await d.button('Log meal').tap(); await d.ctx.clock.runFor(500);
  await eq('late result arrived', () => d.page.evaluate(() => window.lateResult), true);
  await eq('form', () => box.inputValue(), '');
  await d.tab('Today'); await eq('Home', async () => (await d.home()).in, 650);
  return 'logged 650 once, form stayed empty';
});

check('19 Calories in text: decimals and several figures', async t => {
  const d = await t.device(); await d.open('#/log');
  const cases = [['yogurt 12.5 calories', 13], ['eggs 200 cal and toast 150 cal', 350], ['Rice bowl 1,200', 1200]];
  let total = 0;
  for (const [typed, kcal] of cases) {
    await d.main.getByRole('textbox').first().fill(typed); await d.button('Log meal').tap(); total += kcal;
    await eq(typed, async () => (await d.stored()).entries.reduce((n, e) => n + e.kcal, 0), total);
  }
  return cases.map(c => c.join(' = ')).join('; ');
});

check('20 Setting another workout as today pauses the live one', async t => {
  const d = await t.device(); await d.open(); await d.status('Live'); await d.ctx.clock.runFor(5000);
  await d.tab('Workouts'); await d.main.getByRole('link', { name: 'Week 4 Day B' }).tap();
  await d.button("Set as today's workout").tap(); await d.ctx.clock.fastForward('10:00');
  await d.tab('Workouts'); await d.main.getByRole('link', { name: HERO }).tap();
  return `first session reads ${await eq('paused timer', d.timer, '00:05')} ten minutes later`;
});

check('22 Opens on Week 4 Day A with its weights, whatever the date', async t => {
  const seen = [];
  for (const day of ['2026-12-23', '2027-01-20', '2026-11-30']) {
    const d = await t.device({ time: new Date(`${day}T10:00:00-08:00`).getTime() }); await d.open();
    await eq(`title on ${day}`, d.title, HERO); await eq(`lifts on ${day}`, () => heroLifts(d), WEEK4A);
    await d.page.reload(); await eq(`title on ${day}, reopened`, d.title, HERO);
    seen.push(day);
  }
  return `${WEEK4A.map(s => s.match(/\d+ lb/)[0]).join(' / ')} on ${seen.join(', ')}`;
});

check(`23 All 185 weights on the plan and on ${SESSIONS} Workout Details`, async t => {
  same('spreadsheet rows', TARGETS.length, 185); same('my rounding against the spreadsheet', withMaxes(MAXES), TARGETS);
  const d = await t.device(); await d.open();
  await d.openPlan(); await d.week(4);
  const lbs = async day => rowsIn(await d.region(`Week 4 Day ${day}`).innerText()).flatMap(r => r[1].match(/(\d+) lb/)?.[1] ?? []).join('/');
  same('Week 4 Day B, C and D', [await lbs('B'), await lbs('C'), await lbs('D')], ['170/170/205/185', '140/175/175/215/160', '280']);
  const n = await planMatches(d, MAXES, true);
  same('rows counted', n, { loaded: 185, light: ACCESSORIES, pages: SESSIONS, loadedOnDetail: 185, lightOnDetail: ACCESSORIES });
  return `${n.loaded} weights on 14 weeks, ${n.loadedOnDetail} on ${n.pages} Details with matching plates, no others; ${n.light} accessories without a weight`;
});

check('24 Accessories have no weight, warm-up is one entry without sets', async t => {
  const d = await t.device(); await d.open();
  const warm = 'Snatch day warm-up, ~15 min incl. ramp sets', extras = [['Chest-supported DB row (upper back)', '2×10'], ['Face pull or band pull-apart (posture)', '2×15'], ['Pallof press (core)', '2×10/side']];
  const audit = async (where, rows, boxes) => {
    const text = await d.main.innerText();
    same(`${where} rows`, rowsIn(text).map(r => r[0]), [...WEEK4A.map(s => s.split(/ \d+×/)[0]), ...rows.map(r => r[0])]);
    same(`${where} accessories`, rowsIn(text).slice(4), rows);
    same(`${where} warm-up lines`, textLines(text).filter(l => /warm-up/i.test(l) && !l.startsWith('~')), [warm]); // the session brief also mentions it
    const names = await d.main.getByRole('checkbox').evaluateAll(els => els.map(e => e.getAttribute('aria-label')));
    ok(names.length === boxes && !names.some(n => /warm/i.test(n)), `${where}: ${names.length} set checkboxes, expected ${boxes}: ${names}`);
  };
  await audit('hero', [], 15);
  await d.button('Show accessory work (3)').tap(); await audit('hero with accessories', extras, SETS);
  await d.set('Pallof press (core)', 2).tap(); await eq('accessory set', d.done, `1 of ${SETS} done`);
  await d.button('Hide accessory work (3)').tap(); await audit('hero again', [], 15);
  await d.hero.getByRole('link', { name: HERO }).tap(); await eq('Detail', d.h1, HERO); await audit('Detail', extras, SETS);
  await d.openPlan(); await d.week(4); ok(!await d.main.getByRole('checkbox').count(), 'the plan has set checkboxes');
  same('plan accessories', rowsIn(await d.region(HERO).innerText()).slice(4), extras);
  return `${extras.map(e => e.join(' ')).join(', ')}; "${warm}"`;
});

check('25 Weeks 1 to 3 are completed, week 4 is current', async t => {
  const d = await t.device(); await d.open(); await d.openPlan();
  await eq('opens on the current week', d.h1, 'Week 4');
  const links = d.page.getByRole('navigation', { name: 'Plan weeks' }).getByRole('link');
  const picker = () => links.evaluateAll(as => as.map(a => {
    const tick = a.querySelector('svg'), b = tick?.getBoundingClientRect();
    return `${a.getAttribute('aria-label').replace(/^Week (\d+), .*, /, '$1 ')}${tick?.checkVisibility() && b.width >= 10 && getComputedStyle(tick).stroke !== 'none' ? ' tick' : ''}`;
  }));
  await eq('picker', picker, ['1 completed tick', '2 completed tick', '3 completed tick', '4 current', ...Array.from({ length: 10 }, (_, i) => `${i + 5} to do`)]);
  for (let n = 1; n <= 14; n++) {
    await d.week(n); await eq(`week ${n}`, async () => (await d.main.innerText()).match(/\d of 3 core done/)?.[0], n < 4 ? '3 of 3 core done' : '0 of 3 core done');
    // The finished weeks carry no date, and must not pass for work done today.
    same(`week ${n} sessions marked completed`, textLines(await d.main.innerText()).filter(l => /^Completed/.test(l)), n < 4 ? ['Completed', 'Completed', 'Completed'] : []);
  }
  const shown = (await picker()).slice(0, 5).join(', ');
  await d.tab('Today'); await eq('hero', d.title, HERO); same('done today', await d.main.getByRole('region', { name: 'Done today' }).count(), 0);
  return `picker ${shown}; weeks 1 to 3 read "Completed" without a date, none of them counts as done today`;
});

const saveMaxes = async (d, values) => {
  await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap();
  const form = d.page.getByRole('form', { name: 'Maxes' });
  for (const [label, v] of Object.entries(values)) await form.getByLabel(label).fill(String(v));
  await d.button('Save maxes').tap();
};

check('26 A new max moves every weight of that lift and nothing else', async t => {
  const d = await t.device(); await d.open();
  const editorShows = async () => {
    await d.button('Edit').tap(); const boxes = d.sheet.getByRole('group', { name: /^Lift \d+$/ });
    const seen = (await boxes.evaluateAll(bs => bs.map(b => b.querySelector('output').innerText.trim()))).filter(Boolean).map(s => s.match(/\d+ lb$/)?.[0]);
    await d.button('Cancel', d.sheet).tap(); await d.sheet.waitFor({ state: 'hidden' }); return seen.join('/');
  };
  const heroShows = async () => (await heroLifts(d)).map(s => s?.match(/\d+ lb/)?.[0]).join('/');
  const all = async want => { await d.tab('Today'); await eq('hero', heroShows, want); same('editor', await editorShows(), want); };
  await all('135 lb/125 lb/160 lb/220 lb');
  await d.main.getByRole('link', { name: 'Settings and backup' }).tap();
  ok(/percentages are of your full max/i.test(await d.main.innerText()), 'Settings does not say that percentages are of the full max');

  const up = { ...MAXES, snatch: 195 }, moved = withMaxes(up).filter((r, i) => r[6] !== TARGETS[i][6]).length;
  await saveMaxes(d, { Snatch: 195 });
  await all('140 lb/135 lb/170 lb/220 lb'); await planMatches(d, up, true);
  await d.page.reload(); await all('140 lb/135 lb/170 lb/220 lb'); await planMatches(d, up);

  await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap();
  await d.button(/^Reset to 185/).tap(); await all('135 lb/125 lb/160 lb/220 lb'); await planMatches(d);

  const other = { snatch: 180, cj: 242, back: 315, front: 261, deadlift: 435 }; // every field drives its own lift
  await saveMaxes(d, { Snatch: 180, 'Clean & Jerk': 242, 'Back Squat': 315, 'Front Squat': 261, 'Conventional Deadlift': 435 }); await planMatches(d, other);
  return `Snatch 195 moved ${moved} of ${TARGETS.filter(r => liftOf(r[2]) === 'snatch').length} snatch rows and no other; kept after reload; reset gives 135`;
});

check('27 Blank and absurd maxes are refused and change nothing', async t => {
  const d = await t.device(); await d.open(); const refused = [];
  await saveMaxes(d, { Snatch: 190 }); await d.ctx.clock.fastForward(10_000);
  const before = JSON.stringify(await d.stored());
  for (const [label, v] of [['Snatch', ''], ['Snatch', '0'], ['Clean & Jerk', '-230'], ['Back Squat', '44'], ['Front Squat', '1501'], ['Conventional Deadlift', ''], ['Conventional Deadlift', '44'], ['Conventional Deadlift', '1501'], ['Snatch', '999999'], ['Snatch', '1e9']]) {
    await d.page.reload(); await saveMaxes(d, { [label]: v });
    await d.page.getByRole('status').filter({ hasText: /from 45 to 1500/ }).waitFor();
    same(`${label} "${v}"`, JSON.stringify(await d.stored()), before); refused.push(v || 'blank');
    await d.tab('Today'); await eq('hero', () => d.lift('Snatch from floor'), 'Snatch from floor 5×2 @ 73% · 140 lb RPE 7'); // 138.7
  }
  return `refused ${refused.join(', ')}; kept 190`;
});

const finish3 = async (d, sessions) => { for (const s of sessions) { await eq('hero', d.title, s); await d.status('Completed'); } };

check('28 Completing a session moves the hero to the next one', async t => {
  const d = await t.device(); await d.open();
  const doneRow = d.main.getByRole('link', { name: `${HERO} done` }), weekDone = async n => { await d.openPlan(); await d.week(n); const s = await d.coreDone(); await d.tab('Today'); return s; };
  await d.set('Snatch from floor', 1).tap(); await d.status('Completed');
  await eq('hero', d.title, 'Week 4 Day B'); await doneRow.waitFor(); await d.page.reload(); await eq('hero after reload', d.title, 'Week 4 Day B'); await doneRow.waitFor();
  same('week 4', await weekDone(4), '1 of 3 core done');

  await d.status('Completed'); await eq('hero', d.title, 'Week 4 Day C');
  await d.button('Undo').tap(); await eq('hero after Undo', d.title, 'Week 4 Day B');
  ok(!await d.main.getByRole('link', { name: 'Week 4 Day B done' }).count(), 'Undo left the done row');
  await d.page.reload(); await eq('hero after Undo and reload', d.title, 'Week 4 Day B'); same('week 4 after Undo', await weekDone(4), '1 of 3 core done');

  await finish3(d, ['Week 4 Day B', 'Week 4 Day C']); await eq('after all three', d.title, 'Week 5 Day A');
  same('week 4 finished', await weekDone(4), '3 of 3 core done'); await d.page.reload(); await eq('reopened', d.title, 'Week 5 Day A');
  await d.openPlan(); await eq('plan opens on', d.h1, 'Week 5');
  ok(/completed$/.test(await d.page.getByRole('link', { name: /^Week 4,/ }).getAttribute('aria-label')), 'week 4 is not marked completed');
  return 'A > B, reload, Undo B, B > C > Week 5 Day A, week 4 marked completed';
});

check('29 Skipping Day C and picking any session', async t => {
  const d = await t.device(); await d.open(); await finish3(d, ['Week 4 Day A', 'Week 4 Day B']); await eq('hero', d.title, 'Week 4 Day C');
  await d.pick(5, 'A'); await d.page.reload(); await eq('pick after reload', d.title, 'Week 5 Day A');
  await d.status('Completed'); await eq('after Week 5 Day A', d.title, 'Week 5 Day B');
  await d.page.reload(); await eq('reopened', d.title, 'Week 5 Day B');

  const e = await t.device(); await e.open(); await e.pick(9, 'B');
  await eq('its weights', () => e.lift('Clean from floor (squat or power clean)'), 'Clean from floor (squat or power clean) 5×1 @ 87% · 200 lb RPE 8');
  await e.ctx.clock.fastForward('24:00:00'); await eq('next day, left open', e.title, 'Week 9 Day B');
  await e.page.reload(); await eq('next day, reopened', e.title, 'Week 9 Day B');
  ok(/December 24/.test(await e.main.innerText()), 'the day did not change');
  await e.pick(4, 'C'); await e.page.reload(); await eq('second pick', e.title, 'Week 4 Day C');
  return 'Week 5 Day A picked past Day C > Week 5 Day B; Week 9 Day B still picked on Dec 24';
});

/* ---------- version 1 of the app, which seeded made-up samples ---------- */
const V1_HERO = 'Snatch + Clean & Jerk — Meso 2 Wk 3';
if (OLD) check('0 Record scripts/v1-state.json from the version 1 app', async t => {
  t.server.root = OLD;
  const at = s => new Date(`${s}-08:00`).getTime();
  const d = await t.device({ time: at('2026-12-21T18:00:00') }); await d.open(); await eq('version 1', d.title, V1_HERO);
  for (const n of [1, 2, 3]) await d.set('Snatch', n).tap();
  await d.quick('Meal', 'Rice & eggs', 610); await d.quick('Burn', 'Bike', 260, 30);
  await d.hero.getByRole('link', { name: V1_HERO }).tap();
  for (const [k, v] of [['Green zone minutes', 30], ['Yellow zone minutes', 25], ['MEPs', 190], ['Avg HR', 129], ['Session notes', 'Bar path good, "third" pull late']]) await d.main.getByLabel(k).fill(String(v));
  const openOld = async name => { await d.tab('Workouts'); await d.main.getByRole('link', { name }).tap(); };
  await openOld('Snatch + Clean & Jerk — Meso 2 Wk 2'); await d.main.getByLabel('Session notes').fill('Own words on an old sample');
  await openOld('Squat + Press — Meso 2 Wk 4 Deload'); await d.button('Edit').tap(); await d.fillLift(1, { Sets: 4, Load: 71 }); await d.save();
  const create = async (title, date, lifts) => {
    await d.tab('Workouts'); await d.button('+ New Workout').tap(); await d.sheet.getByLabel('Title').fill(title); await d.sheet.getByLabel('Date').fill(date);
    for (const [i, l] of lifts.entries()) { if (i) await d.button('+ Add lift', d.sheet).tap(); await d.fillLift(i + 1, l); }
    await d.save();
  };
  await create('Heavy Pulls', '2026-12-26', [{ name: 'Clean Pull', Sets: 3, Reps: '2', Load: 100 }, { name: 'Good Morning', Sets: 3, Reps: '8', Load: 40, unit: 'kg' }, { name: 'Plank', Sets: 2, Reps: '40s', Load: '' }]);
  await create('Easy Technique', '2026-12-18', [{ name: 'Power Snatch', Sets: 4, Reps: '2', Load: 70, zone: 'Blue' }]);
  await d.tab('Log'); await d.button('Training note').tap(); await d.main.getByRole('textbox', { name: 'Training note' }).fill('Hips quick today'); await d.button('Save note').tap();
  await d.open('#/settings'); for (const [k, v] of [['Calories in', 2450], ['Calories out', 2950], ['Active min', 75]]) await d.main.getByLabel(k).fill(String(v));
  const live = await t.device({ time: at('2026-12-23T09:30:00') }); await live.open(); await live.set('Snatch', 1).tap(); await live.status('Live');
  const out = { used: await d.stored(), live: await live.stored() };
  ok(out.used.v === 1 && out.used.workouts.length === 13 && out.live.workouts.some(w => w.status === 'live'), 'that is not the version 1 app');
  await writeFile(V1_FILE, `{\n${Object.entries(out).map(([k, s]) => `"${k}": {"v": 1, "todayId": ${JSON.stringify(s.todayId)}, "goals": ${JSON.stringify(s.goals)},\n "workouts": [\n  ${s.workouts.map(w => JSON.stringify(w)).join(',\n  ')}],\n "entries": [${s.entries.map(e => JSON.stringify(e)).join(',\n  ')}]}`).join(',\n')}\n}\n`);
  return `${out.used.workouts.length} workouts, ${out.used.entries.length} entries, and a live session`;
});

const KEPT = ['Easy Technique', 'Heavy Pulls', 'Snatch + Clean & Jerk — Meso 2 Wk 2', V1_HERO, 'Squat + Press — Meso 2 Wk 4 Deload'];
const migrated = async (d, old) => {
  const now = await d.stored(), titles = s => s.workouts.map(w => w.title).sort();
  same('workouts kept', titles(now), KEPT);
  const pickKeys = (from, like) => Object.fromEntries(Object.keys(like).map(k => [k, from[k]]));
  for (const was of old.workouts.filter(w => KEPT.includes(w.title))) {
    const is = now.workouts.find(w => w.id === was.id), { lifts, ...rest } = was;
    same(`${was.title}`, pickKeys(is, rest), rest);
    const plain = ({ unit, ...l }) => l; // a percentage now names the max it is taken from
    same(`${was.title} lifts`, is.lifts.map((l, i) => pickKeys(l, plain(lifts[i] ?? {}))), lifts.map(plain));
  }
  same('maxes', now.maxes, MAXES);
  same('new fields start empty', now.workouts.flatMap(w => [w.readiness, w.pain, ...w.lifts.map(l => l.missedReps)]).filter(v => v !== null), []);
  same('log entries', now.entries, old.entries); same('goals', now.goals, old.goals);
  await d.tab('Today'); await eq('hero', d.title, HERO); await eq('its lifts', () => heroLifts(d), WEEK4A);
  const open = async title => { await d.tab('Workouts'); await d.main.getByRole('link', { name: title }).tap(); await eq('opened', d.h1, title); };
  await open('Heavy Pulls'); same('custom weights', rowsIn(await d.main.innerText()), [['Clean Pull', '3×2 @ 100% · 230 lb'], ['Good Morning', '3×8 · 40 kg'], ['Plank', '2×40s']]);
  await open('Easy Technique'); same('custom weights', rowsIn(await d.main.innerText()), [['Power Snatch', '4×2 @ 70% · 130 lb']]);
  await open('Squat + Press — Meso 2 Wk 4 Deload'); same('edited sample', rowsIn(await d.main.innerText())[0], ['Back Squat', '4×3 @ 71% · 215 lb']);
  await open(V1_HERO); await eq('ticks', d.done, '3 of 12 done');
  for (const [k, v] of [['Green zone minutes', '30'], ['Yellow zone minutes', '25'], ['MEPs', '190'], ['Avg HR', '129'], ['Session notes', 'Bar path good, "third" pull late']]) await eq(k, () => d.main.getByLabel(k).inputValue(), v);
  await d.tab('Log'); for (const e of old.entries) await d.button(`Delete ${e.text}`).waitFor();
  await d.open('#/settings'); await eq('goals', async () => [await d.main.getByLabel('Calories in').inputValue(), await d.main.getByLabel('Calories out').inputValue(), await d.main.getByLabel('Active min').inputValue()], ['2450', '2950', '75']);
  return now;
};

check('30 Opening on a version 1 phone keeps what was logged and drops the samples', async t => {
  const { used, live } = JSON.parse(await readFile(V1_FILE, 'utf8'));
  same('fixture', [used.v, used.workouts.length, used.entries.map(e => e.type)], [1, 13, ['meal', 'burn', 'note']]);
  const d = await t.device({ state: used }); await d.open();
  const now = await migrated(d, used), raw = () => d.page.evaluate(k => localStorage.getItem(k), KEY), once = await raw();
  for (let i = 0; i < 2; i++) { await d.page.reload(); await d.tab('Today'); await eq('hero', d.title, HERO); ok(await raw() === once, 'opening it again changed the data'); }

  const b = await t.device(); await b.open('#/settings');
  await b.importFile('old-backup.json', JSON.stringify({ app: 'barbell-tracker', exportedAt: '2026-12-21T18:30:00.000Z', ...used }, null, 2));
  await b.page.getByRole('status').filter({ hasText: 'Backup imported' }).waitFor(); same('imported file', await migrated(b, used), now);

  const l = await t.device({ state: live }); await l.ctx.clock.pauseAt(MORNING + 1000); await l.open();
  const since = live.workouts.find(w => w.status === 'live').startedAt, reads = later => { const n = Math.floor((MORNING + 1000 + later - since) / 1000); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
  const shown = reads(0); ok(/^(29|30):/.test(shown), `the fixture went live at the wrong time: ${shown}`);
  await eq('live session stays the hero', l.title, V1_HERO); await eq('timer', l.timer, shown); await l.ctx.clock.runFor(5000); await eq('timer runs', l.timer, reads(5000));
  await eq('its tick', l.done, '1 of 12 done'); await l.page.reload(); await l.ctx.clock.runFor(4000); await eq('after reload', l.timer, reads(9000));
  await l.status('Completed'); await eq('then the plan', l.title, HERO);
  return `8 untouched samples gone, kept ${KEPT.length} workouts and ${used.entries.length} entries; same from a backup file; live timer went on at ${shown}`;
});

check('31 A version 2 backup carries maxes and progress', async t => {
  const a = await t.device({ init: () => { Object.defineProperty(navigator, 'canShare', { value: undefined }); } }); await a.open();
  await saveMaxes(a, { Snatch: 195, 'Front Squat': 270 }); await a.tab('Today'); await finish3(a, ['Week 4 Day A', 'Week 4 Day B']); await a.pick(6, 'C'); await a.set('Power snatch from floor', 2).tap();
  await a.open('#/settings'); const [file] = await Promise.all([a.page.waitForEvent('download'), a.button(/^Export/).tap()]);
  const b = await t.device(); await b.open('#/settings'); await b.importFile('backup.json', await readFile(await file.path(), 'utf8'));
  await eq('state', b.stored, await a.stored()); await b.page.reload(); await b.tab('Today'); await eq('hero', b.title, 'Week 6 Day C');
  ok(await b.set('Power snatch from floor', 2).isChecked(), 'the ticked set is lost');
  await planMatches(b, { ...MAXES, snatch: 195, front: 270 });
  await b.week(4); await eq('week 4', b.coreDone, '2 of 3 core done');
  return 'maxes 195 and 270, two sessions done, Week 6 Day C picked and one set ticked, all there';
});

const DIFFERS = 'This saved session differs from the current plan. Reset to the plan to load the current one.';
check('32 Editing a plan session shows its weight, keeps cues and ticks, and can be reset', async t => {
  const d = await t.device(); await d.open(); const first = 'Snatch from floor', cue = 'Quality over load: stop the set if bar swings away or you miss twice.';
  await d.set(first, 1).tap(); await d.set(first, 4).tap(); await d.set('Back squat', 2).tap();
  const ticks = async () => { const on = []; for (const [n, k] of [[first, 5], ['Back squat', 4]]) for (let i = 1; i <= k; i++) if (await d.set(n, i).isChecked()) on.push(`${n} ${i}`); return on; };
  const want = [`${first} 1`, `${first} 4`, 'Back squat 2'];
  await d.button('Edit', d.hero).tap();
  const box = d.sheet.getByRole('group', { name: 'Lift 1', exact: true }), shown = () => box.getByRole('status').innerText();
  await eq('editor', shown, 'Working weight 135 lb');
  await box.getByLabel('Load').fill(''); await eq('no percentage', () => box.getByText(/Working weight/).filter({ visible: true }).count(), 0);
  await box.getByLabel('Load').press('8'); await eq('typed 8', shown, 'Working weight 15 lb'); await box.getByLabel('Load').press('1'); await eq('typed 81', shown, 'Working weight 150 lb');
  await d.save();
  const edited = `${first} 5×2 @ 81% · 150 lb RPE 7`;
  await eq('hero', () => d.lift(first), edited); same('ticks', await ticks(), want); await d.page.reload(); await eq('after reload', () => d.lift(first), edited); same('ticks after reload', await ticks(), want);
  await eq('other lifts', async () => (await heroLifts(d)).slice(1), WEEK4A.slice(1));
  await d.hero.getByRole('link', { name: HERO }).tap(); await d.main.getByText(cue, { exact: true }).waitFor(); await d.main.getByText(DIFFERS).waitFor();
  await d.button('Reset to the plan').tap(); await eq('reset', () => d.lift(first), WEEK4A[0]); await eq('reset sets', d.done, `0 of ${SETS} done`); same('differs line after the reset', await d.main.getByText(DIFFERS).count(), 0);
  await d.page.reload(); await eq('reset after reload', () => heroLifts(d), WEEK4A); await d.main.getByText(cue, { exact: true }).waitFor();
  return '135 lb, typing 8 then 1 gives 15 then 150 lb; 3 ticks and the cue kept; reset gives 135 lb';
});

check('35 A live session always holds Today', async t => {
  const d = await t.device(); await d.open();
  await d.status('Completed'); await d.openPlan(); await d.week(5);
  await d.main.getByRole('region', { name: 'Week 5 Day B' }).getByRole('button', { name: "Set as today's workout" }).tap();
  await eq('picked', d.title, 'Week 5 Day B');
  await d.main.getByRole('link', { name: `${HERO} done` }).tap(); await d.status('Live');
  await d.tab('Today'); await eq('live again', d.title, HERO);
  await d.open('#/workout/plan-w4-b'); await d.status('Completed'); await d.button('Undo').tap();
  await d.tab('Today'); await eq('after completing and undoing another', d.title, HERO);
  return `${HERO} stayed on Today while live`;
});

check('36 The plan can be finished with a session skipped', async t => {
  const d = await t.device(); await d.open();
  for (const day of ['a', 'b', 'c']) { await d.open(`#/workout/plan-w14-${day}`); await d.status('Completed'); }
  await d.tab('Today'); await d.main.getByRole('heading', { name: 'No workout today' }).waitFor();
  await d.openPlan(); await eq('plan opens on', () => d.main.getByRole('heading', { level: 1 }).innerText(), 'Week 14');
  return 'Week 14 done, no jump back to Week 4';
});

check('37 Full or blocked storage never loses what is stored', async t => {
  const v1 = JSON.stringify(JSON.parse(await readFile(V1_FILE, 'utf8')).used);
  const init = ([key, raw]) => {
    if (raw) localStorage.setItem(key, raw);
    Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  };
  const d = await t.device({ init, initArg: [KEY, v1] }); await d.open();
  await d.page.getByRole('status').filter({ hasText: 'Not saved' }).waitFor();
  await eq('stored data', () => d.page.evaluate(k => localStorage.getItem(k), KEY), v1);
  await d.tab('Log'); await d.main.getByRole('button', { name: /^Delete / }).first().waitFor();
  const fresh = await t.device({ init, initArg: [KEY, null] }); await fresh.open(); await eq('fresh phone', fresh.title, HERO);
  return 'old data untouched and shown, warning visible, fresh phone still opens';
});

/* ---------- the rewritten plan: five maxes, core days, an optional day, warm-ups and how it felt ---------- */
const badges = root => root.locator('.badge').evaluateAll(els => els.map(e => e.textContent.trim()));
const DEADLIFT = 'Conventional deadlift from floor';
const HINGE = 'Deadlift & hinge prep, ~10 min';

check('38 A new deadlift max moves every deadlift weight, live, and nothing else', async t => {
  const d = await t.device(), rows = TARGETS.filter(r => liftOf(r[2]) === 'deadlift');
  const RDL = { 4: [40, 160], 5: [35, 140], 6: [42.5, 170], 7: [45, 180], 8: [47.5, 190], 9: [50, 200], 10: [37.5, 150], 11: [45, 180], 12: [42.5, 170], 13: [37.5, 150] };
  same('deadlift rows', rows.map(r => `${r[0]}${r[1]}`), [...[4, 5, 6, 7, 8, 9, 10, 11, 12].map(w => `${w}D`), ...Object.keys(RDL).map(w => `${w}C`)].sort((a, b) => parseInt(a) - parseInt(b) || a.slice(-1).localeCompare(b.slice(-1))));
  same('deadlift rows counted', rows.length, 19);
  const rdlLine = async (d, w, m = 1) => { const sr = w <= 7 && w !== 5 ? 3 : 2, [pct, lb] = RDL[w]; return eq(`Week ${w} RDL`, () => d.lift('Romanian deadlift (hamstrings)'), `Romanian deadlift (hamstrings) ${sr}×8 @ ${pct}% · ${Math.floor(pct * 400 * m / 500 + 0.5) * 5} lb RPE ${w === 5 || w === 10 ? 5.5 : 7}`); };
  const rdlAll = async (d, m = 1) => { for (const w of Object.keys(RDL).map(Number)) { await d.session(w, 'C'); await rdlLine(d, w, m); } };
  await rdlAll(d);
  await d.session(4, 'D'); await eq('at 400', () => d.lift(DEADLIFT), `${DEADLIFT} 3×5 @ 70% · 280 lb RPE 6.5`); await d.main.getByText('Each side 45 + 45 + 25 + 2.5', { exact: true }).waitFor();
  await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap();
  const fields = d.page.getByRole('form', { name: 'Maxes' }).getByRole('spinbutton');
  same('max fields', await fields.evaluateAll(els => els.map(e => [e.labels[0].innerText.trim(), e.value])),
    [['Snatch (lb)', '185'], ['Clean & Jerk (lb)', '230'], ['Back Squat (lb)', '305'], ['Front Squat (lb)', '255'], ['Conventional Deadlift (lb)', '400']]);
  await saveMaxes(d, { 'Conventional Deadlift': 415 }); // no reload from here to the new weights
  const up = { ...MAXES, deadlift: 415 }, moved = withMaxes(up).filter((r, i) => r[6] !== TARGETS[i][6]);
  ok(moved.length > 5 && moved.every(r => r[1] === 'D' || (r[1] === 'C' && /Romanian/.test(r[2]))), 'the new max proves too little');
  await d.session(4, 'D'); await eq('at 415', () => d.lift(DEADLIFT), `${DEADLIFT} 3×5 @ 70% · 290 lb RPE 6.5`);
  await d.main.getByText('Each side 45 + 45 + 25 + 5 + 2.5', { exact: true }).waitFor();
  await rdlAll(d, 415 / 400);
  await planMatches(d, up); await d.page.reload(); await planMatches(d, up);
  await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap(); await d.button('Reset to 185 / 230 / 305 / 255 / 400').tap(); await planMatches(d);

  // The editor picks the max from the name. A Romanian deadlift has no max of its own.
  await d.tab('Workouts'); await d.button('+ New Workout').tap(); const box = d.sheet.getByRole('group', { name: 'Lift 1', exact: true });
  const unit = () => box.getByLabel('Unit').inputValue();
  await box.getByLabel('Load').fill('50');
  for (const [name, want] of [['Conventional Deadlift', 'deadlift'], ['Romanian Deadlift', '%'], ['Deadlift', 'deadlift'], ['Front Squat', 'front']]) { await box.getByLabel('Lift name').fill(name); await eq(name, unit, want); }
  await box.getByLabel('Lift name').fill('Conventional Deadlift'); await eq('editor weight', () => box.getByRole('status').innerText(), 'Working weight 200 lb');
  return `415 moved ${moved.length} of ${rows.length} deadlift rows (9 Day D, 10 Day C RDL) and no other; Weeks 4–13 RDL read ${Object.values(RDL).map(x => x[1]).join(', ')} lb at 400; kept after reload; reset gives 280 lb`;
});

check('39 Day C is core, Day D is optional and only in weeks 4 to 12', async t => {
  const d = await t.device(); await d.open(); same('hero', await badges(d.hero), ['Core']);
  await d.openPlan(); let cards = 0;
  for (let week = 1; week <= 14; week++) {
    await d.week(week); const days = daysOf(week);
    same(`week ${week} days`, await d.main.getByRole('region', { name: /^Week \d+ Day/ }).evaluateAll(els => els.map(e => e.getAttribute('aria-label'))), days.map(x => `Week ${week} Day ${x}`));
    for (const day of days) { same(`Week ${week} Day ${day} badge`, await badges(d.region(`Week ${week} Day ${day}`)), [day === 'D' ? 'Optional' : 'Core']); cards++; }
    const text = await d.main.innerText(); ok(text.includes('Rotate A → B → C at your own pace'), `week ${week} does not explain the rotation`);
    same(`week ${week} says Day D is optional`, /Day D is optional/.test(text), days.includes('D'));
    ok(!/optional/i.test(await d.region(`Week ${week} Day C`).innerText()) || week === 14, `week ${week} Day C reads as optional`); // week 14 has an optional front squat
  }
  await d.session(4, 'C'); same('Detail C', (await badges(d.main))[0], 'Core'); ok(/core/i.test(await d.main.innerText()), 'no word on Day C being core');
  await d.session(4, 'D'); same('Detail D', (await badges(d.main))[0], 'Optional');
  await d.tab('Workouts'); const item = day => d.main.getByRole('link', { name: `Week 4 Day ${day}` });
  for (const day of ['A', 'B', 'C']) same(`Workouts, Day ${day}`, await badges(item(day)), []);
  same('Workouts, Day D', await badges(item('D')), ['Optional']);
  return `${cards} cards: Core on every A, B and C, Optional on the 9 Day D`;
});

check('40 Day D is offered but never suggested, and can be picked, started, logged and completed', async t => {
  const d = await t.device(); await d.open(); const offer = d.main.getByRole('region', { name: 'Optional session' });
  const offered = async () => (await offer.count() ? `${(await offer.innerText()).match(/Week \d+ Day D/)?.[0]} ${await badges(offer)}` : null);
  await eq('offer at the start', offered, 'Week 4 Day D Optional');
  await finish3(d, ['Week 4 Day A', 'Week 4 Day B', 'Week 4 Day C']); await eq('after Day C', d.title, 'Week 5 Day A'); // straight past Day D
  await eq('still offered', offered, 'Week 4 Day D Optional'); await d.page.reload(); await eq('hero after reload', d.title, 'Week 5 Day A');
  await d.openPlan(); await d.week(4); await eq('week 4', d.coreDone, '3 of 3 core done');
  ok(/completed$/.test(await d.page.getByRole('link', { name: /^Week 4,/ }).getAttribute('aria-label')), 'week 4 waits for Day D');

  await d.tab('Today'); await offer.getByRole('link').tap(); await eq('opens', d.h1, 'Week 4 Day D');
  await d.button("Set as today's workout").tap(); await eq('hero', d.title, 'Week 4 Day D'); same('its badge', await badges(d.hero), ['Optional']);
  await eq('not offered twice', offered, null); await d.main.getByText(HINGE).waitFor();
  await d.set(DEADLIFT, 1).tap(); await d.button('Show accessory work (3)').tap(); await d.set('Ab wheel or suitcase carry (core)', 1).tap(); await eq('sets', d.done, '2 of 10 done');
  await d.status('Live'); await d.ctx.clock.fastForward('45:00'); await d.status('Completed');
  await eq('then the core', d.title, 'Week 5 Day A'); await d.main.getByRole('link', { name: 'Week 4 Day D done' }).waitFor(); await eq('next offer', offered, 'Week 5 Day D Optional');
  await d.page.reload(); await d.session(4, 'D'); await eq('kept', d.done, '2 of 10 done'); await eq('timer', d.timer, '45:00');
  await d.openPlan(); await d.week(4); await eq('week 4', d.coreDone, '3 of 3 core done'); ok(/Completed Dec 23/.test(await d.region('Week 4 Day D').innerText()), 'Day D is not marked completed');

  const e = await t.device(); // a Day D alone moves nothing
  for (const week of [4, 9]) { await e.session(week, 'D'); await e.status('Completed'); }
  await e.tab('Today'); await eq('hero after Day D of weeks 4 and 9', e.title, HERO); await eq('no offer left in week 4', () => e.main.getByRole('region', { name: 'Optional session' }).count(), 0);
  await e.openPlan(); await eq('week 4 is still current', e.h1, 'Week 4'); await eq('week 4', e.coreDone, '0 of 3 core done');
  ok(/current$/.test(await e.page.getByRole('link', { name: /^Week 4,/ }).getAttribute('aria-label')) && /to do$/.test(await e.page.getByRole('link', { name: /^Week 9,/ }).getAttribute('aria-label')), 'Day D counts toward a week');
  await e.session(13, 'A'); await e.status('Completed'); await e.tab('Today'); await eq('taper', e.title, 'Week 13 Day B'); same('no offer in week 13', await e.main.getByRole('region', { name: 'Optional session' }).count(), 0);
  return 'offered through week 4, skipped by A > B > C > Week 5 Day A, picked, timed 45:00, logged 2 of 10 sets, completed; the core count and hero ignore it';
});

check('41 Weeks 5 and 10 are active deloads at 70 to 78%', async t => {
  const d = await t.device(), seen = [];
  await d.open(); await d.openPlan();
  for (const week of [5, 10]) {
    await d.week(week); const loads = [];
    for (const day of ['A', 'B', 'C']) {
      const all = rowsIn(await d.region(`Week ${week} Day ${day}`).innerText()), rows = all.filter(r => !/Romanian/.test(r[0])).map(r => r[1]).filter(s => s.includes('@')); same(`Week ${week} Day ${day} main lifts`, rows.length, 4); // the RDL is a light hinge at 35–37.5%
      for (const s of rows) { const [, sets, reps, pct] = s.match(/^(\d+)×(\d+) @ ([\d.]+)%/); loads.push(Number(pct)); ok(sets <= 3 && reps <= 3, `Week ${week} Day ${day} has ${s}`); }
    }
    ok(loads.every(p => p >= 70 && p <= 78), `week ${week} runs at ${loads}`);
    ok(/deload/i.test(await d.main.innerText()), `week ${week} is not called a deload`);
    await d.session(week, 'C'); await eq('RDL', () => d.lift('Romanian deadlift (hamstrings)'), `Romanian deadlift (hamstrings) 2×8 @ ${week === 5 ? 35 : 37.5}% · ${week === 5 ? 140 : 150} lb RPE 5.5`);
    await d.session(week, 'D'); ok(!/RPE 6\.5–7/.test(await d.main.innerText()), `week ${week} Day D asks for a harder RDL than Day C`);
    seen.push(`week ${week} ${Math.min(...loads)}–${Math.max(...loads)}%`); await d.openPlan();
  }
  return `${seen.join(', ')}, 12 lifts each; RDL 2×8 RPE 5.5 on both Day C`;
});

check('42 Week 14 tests one lift a day', async t => {
  const d = await t.device(), seen = []; await d.open(); await d.openPlan(); await d.week(14);
  ok(/48\+ h/.test(await d.main.innerText()), 'the plan page does not ask for 48+ h between tests');
  const never = { A: /squat|clean|jerk/i, B: /squat|snatch/i, C: /snatch|clean|jerk/i };
  for (const [day, test] of Object.entries({ A: 'TEST: Snatch from floor, best clean single 3×1 @ 100% · 185 lb', B: 'TEST: Clean & jerk, best single 3×1 @ 100% · 230 lb', C: 'TEST: Back squat, best single 2×1 @ 100% · 305 lb' })) {
    const rows = rowsIn(await d.region(`Week 14 Day ${day}`).innerText()).map(r => r.join(' '));
    same(`Day ${day} tests`, rows.filter(s => /^TEST|@ (9[5-9]|1\d\d)%/.test(s)), [test]);
    same(`Day ${day}, other test lifts`, rows.filter(s => s.includes('@') && s !== test && never[day].test(s.replace('best clean single', ''))), []);
    if (day === 'C') { same('front squat', rows.filter(s => /front squat/i.test(s)), ['Front squat, crisp technique (optional) 2×2 @ 78% · 200 lb']); ok(!/recovery/i.test(await d.region('Week 14 Day C').innerText()), 'Day C reads as a recovery day'); }
    seen.push(test);
  }
  for (const day of ['A', 'B', 'C']) { await d.session(14, day); ok(/48\+ h/.test(await d.main.innerText()), `Day ${day} does not ask for 48+ h`); }
  return `${seen.join('; ')}; optional front squat 2×2 @ 78%; 48+ h on the plan and all three days`;
});

check('43 The warm-up panel shows the right template, primer, ladder and trim tip', async t => {
  const d = await t.device(), panel = d.main.getByRole('region', { name: 'Warm-up', exact: true }), counts = { ladders: 0, trims: 0 };
  const flat = async loc => (await loc.innerText()).replace(/\s+/g, ' ');
  const open = async (week, day, label) => {
    await d.session(week, day); const b = d.button(label, d.main);
    ok(await b.getAttribute('aria-expanded') === 'false' && !await panel.count(), `Week ${week} Day ${day}: the panel is not closed at first`);
    await b.tap(); await panel.waitFor(); ok(await b.getAttribute('aria-expanded') === 'true', 'the button does not say it is open'); return flat(panel);
  };
  const has = (where, text, ...parts) => { for (const p of parts) ok(text.includes(p), `${where}: no "${p}" in "${text}"`); };
  const headings = () => panel.getByRole('heading', { level: 3 }).allInnerTexts();
  const primer = ['wall sit', 'Spanish squat', '2×30 s', '~2 min', 'band external rotations', '1×15'];
  const ladders = ['Working <75%', 'bar ×3', '~40% ×3', '~55% ×2', '~65% ×1', 'Working 75–84%', '45% ×3', '60% ×2', '70% ×1', 'Working ≥85%', '50% ×2', '65% ×2', '75% ×1', '82–85% ×1', 'PAPE'];
  const label = { A: 'Snatch day warm-up, ~15 min incl. ramp sets', B: 'Clean & jerk day warm-up, ~15 min incl. ramp sets', C: 'Day C warm-up, ~15 min incl. ramp sets' };
  const drills = { A: ['Overhead squat (snatch grip)', 'Snatch balance'], B: ['Clean high pull', 'Hang power clean'], C: ['Hang power snatch', 'Back squat (empty bar), 2-sec pause'] };
  for (let week = 4; week <= 13; week++) for (const day of ['A', 'B', 'C']) {
    const where = `Week ${week} Day ${day}`, text = await open(week, day, label[day]);
    has(where, text, ...primer, ...ladders, ...drills[day], 'Ankle rocks', 'Band pull-apart', '3 reps per move');
    if (week === 4) same(`${where} headings`, (await headings()).map(s => s.replace(/,? ~.*$/, '').trim()), ['Prep', 'Tendon & joint primer', 'Barbell complex', 'Ramp-up sets']);
    const [, , name, , , pct] = TARGETS.find(r => r[0] === week && r[1] === day), current = panel.locator('[aria-current="true"]');
    same(`${where}, ladders marked`, await current.count(), 1);
    has(`${where}, marked ladder`, await flat(current), pct < 75 ? '<75%' : pct < 85 ? '75–84%' : '≥85%', `For ${name} @ ${pct}%`);
    same(`${where}, trim tip stands out`, await panel.locator('.now').count(), week >= 8 ? 1 : 0); if (week >= 8) { has(where, await flat(panel.locator('.now')), 'Weeks 8–13'); counts.trims++; }
    same(`${where}, weights in the panel`, text.match(/\d\s*(lb|kg)\b/g), null); counts.ladders++;
  }
  for (const [day, name] of [['A', 'Test day warm-up, ~12 min'], ['B', 'Test day warm-up, ~12 min'], ['C', 'Squat test day warm-up, ~12 min']]) {
    const text = await open(14, day, name); has(`Week 14 Day ${day}`, text, ...primer, 'Muscle snatch + snatch high pull', 'Ramp sets are listed'); ok(!/PAPE|45% ×3/.test(text), 'test day adds ramps the source rules out');
  }
  const hinge = await open(9, 'D', HINGE); has('Day D', hinge, ...primer.slice(0, 2), '40% ×5', '60% ×3', '70% ×2', '75% ×1', '3 min'); ok(/glute bridge/i.test(hinge) && /bird-dog/i.test(hinge) && /hip hinge/i.test(hinge) && /bar RDL/i.test(hinge) && !/PAPE/.test(hinge), `Day D prep reads "${hinge}"`);

  await open(4, 'A', label.A); await d.set('Snatch from floor', 1).tap(); await eq('one set', d.done, `1 of ${SETS} done`); ok(await panel.isVisible(), 'ticking a set closed the panel');
  await d.button(label.A, d.main).tap(); await eq('closed again', () => panel.count(), 0);
  await d.tab('Today'); ok(!await panel.count(), 'the panel shows on Today'); await d.hero.getByText(label.A, { exact: true }).waitFor();
  return `${counts.ladders} sessions with WU-A, B or C mark the ladder of their first lift, ${counts.trims} stress the 3-rep trim; WU-T and Day D use their own ramps`;
});

const PAIN_NOTE = "Pain is 4 or higher. Consider swapping the movement. If it is sharp, numb, or doesn't clear after the warm-up, consider consulting a clinician.";
check('44 Readiness, pain and missed reps are optional, kept, cleared, and not repeated', async t => {
  const d = await t.device(); await d.session(4, 'A');
  const field = label => d.main.getByRole('combobox', { name: label, exact: true }), miss = name => d.main.getByRole('spinbutton', { name: `${name} missed reps`, exact: true }), note = () => d.main.locator('#pain-note').innerText();
  const kept = async () => { const w = (await d.stored()).workouts.find(x => x.id === 'plan-w4-a'); return [w.readiness, w.pain, w.lifts.map(l => l.missedReps)]; };
  const shown = async () => [await field('Readiness (1–5)').inputValue(), await field('Pain (0–10)').inputValue(), await miss('Snatch from floor').inputValue(), await miss('Back squat').inputValue()];
  const options = label => field(label).locator('option').evaluateAll(os => os.map(o => o.value));
  same('readiness choices', await options('Readiness (1–5)'), ['', '1', '2', '3', '4', '5']); same('pain choices', await options('Pain (0–10)'), ['', ...Array.from({ length: 11 }, (_, i) => String(i))]);
  same('missed-reps fields', await d.main.getByLabel(/ missed reps$/).count(), 7); await eq('empty at first', shown, ['', '', '', '']); same('note at first', (await note()).trim(), '');
  ok(await d.main.getByRole('region', { name: 'How you feel' }).count() === 1, 'no "How you feel" section');

  await field('Readiness (1–5)').selectOption('4');
  for (const [v, want] of [['3', ''], ['4', PAIN_NOTE], ['10', PAIN_NOTE], ['0', ''], ['4', PAIN_NOTE]]) { await field('Pain (0–10)').selectOption(v); await eq(`note at pain ${v}`, async () => (await note()).trim(), want); }
  await miss('Snatch from floor').fill('2'); await miss('Back squat').fill('0'); await d.set('Snatch from floor', 1).tap();
  await eq('after ticking a set', shown, ['4', '4', '2', '0']); await d.page.reload(); await eq('after reload', shown, ['4', '4', '2', '0']); await eq('note after reload', note, PAIN_NOTE);
  same('stored', await kept(), [4, 4, [2, null, null, 0, null, null, null]]);

  await d.status('Completed'); await d.button('Repeat this today').tap(); await eq('repeat', d.title, HERO); await d.hero.getByRole('link', { name: HERO }).tap();
  await eq('repeat starts empty', shown, ['', '', '', '']); same('first one untouched', await kept(), [4, 4, [2, null, null, 0, null, null, null]]);
  await d.session(4, 'A'); await field('Readiness (1–5)').selectOption(''); await field('Pain (0–10)').selectOption(''); await miss('Snatch from floor').fill(''); await miss('Back squat').fill('');
  await eq('note after clearing', async () => (await note()).trim(), ''); await d.page.reload(); await eq('cleared', shown, ['', '', '', '']); same('stored empty', await kept(), [null, null, Array(7).fill(null)]);
  await d.session(4, 'D'); await miss(DEADLIFT).fill('1'); await field('Pain (0–10)').selectOption('5'); await d.page.reload(); await eq('Day D keeps them too', async () => [await miss(DEADLIFT).inputValue(), await note()], ['1', PAIN_NOTE]);
  return `readiness 4, pain 4, missed 2 and 0 kept after reload; note at 4, 10 and 5, not at 0 or 3; "${PAIN_NOTE}"`;
});

check('45 A version 2 phone with four maxes and logged sessions keeps everything', async t => {
  const lift = (name, sets, reps, load, unit, rpe, done = 0) => ({ name, sets, reps, load, unit, zone: null, rpe, cue: '', done: Array.from({ length: sets }, (_, i) => i < done) });
  const base = { duration: null, notes: '', startedAt: null, accMs: 0, zones: { gray: null, blue: null, green: null, yellow: null, red: null }, meps: null, avgHr: null, peakHr: null, sample: false };
  const week4 = done => [lift('Snatch from floor', 5, '2', 73, 'snatch', 7, done), lift('Hang snatch (above knee)', 3, '3', 68, 'snatch', 6.5, done), lift('Snatch pull from floor', 3, '2', 86, 'snatch', 7, done), lift('Back squat', 4, '4', 72, 'back', 7, done)];
  const old = { v: 2, todayId: 'plan-w5-a', goals: { in: 2500, out: 2900, min: 70 }, maxes: { snatch: 190, cj: 235, back: 310, front: 260 },
    workouts: [
      { ...base, id: 'plan-w4-a', title: HERO, date: '2026-12-22', lifts: week4(3), notes: 'Third pull late', status: 'completed', accMs: 3_300_000, zones: { gray: 5, blue: 20, green: 25, yellow: 4, red: 0 }, meps: 150, avgHr: 121, peakHr: 160 },
      { ...base, id: 'plan-w5-a', title: 'Week 5 Day A', date: null, lifts: [lift('Snatch from floor', 3, '2', 62, 'snatch', 5, 1), lift('Hang snatch (above knee)', 3, '2', 60, 'snatch', 5), lift('Snatch pull from floor', 3, '2', 75, 'snatch', 5), lift('Back squat', 3, '3', 65, 'back', 5)], status: 'scheduled' },
      { ...base, id: 'own1', title: 'Hinge Day', date: '2026-12-21', lifts: [lift('Romanian Deadlift', 3, '8', 155, 'lb', 7, 3), lift('Strict Press', 3, '5', 60, '%', null)], status: 'completed' }],
    entries: [{ id: 'e1', type: 'meal', text: 'Rice & eggs', ts: MORNING - 3_600_000, day: '2026-12-23', kcal: 610, min: 0 }, { id: 'e2', type: 'burn', text: 'Walk', ts: MORNING - 1_800_000, day: '2026-12-23', kcal: 130, min: 30 }] };
  const pick = (from, like) => Object.fromEntries(Object.keys(like).map(k => [k, from[k]]));
  const intact = async (d, what) => {
    const now = await d.stored();
    same(`${what}: maxes`, now.maxes, { ...old.maxes, deadlift: 400 }); same(`${what}: goals and picks`, [now.v, now.todayId, now.goals], [2, old.todayId, old.goals]); same(`${what}: entries`, now.entries, old.entries);
    same(`${what}: workouts`, now.workouts.map((w, i) => ({ ...pick(w, old.workouts[i]), lifts: w.lifts.map((l, j) => pick(l, old.workouts[i].lifts[j])) })), old.workouts);
    same(`${what}: new fields`, now.workouts.flatMap(w => [w.readiness, w.pain, ...w.lifts.map(l => l.missedReps)]), Array(3 * 2 + 4 + 4 + 2).fill(null));
    return now;
  };
  const d = await t.device({ state: old }); await d.open(); const once = await intact(d, 'opened');
  await eq('hero', d.title, 'Week 5 Day A'); await eq('Home', d.home, { in: 610, out: 130, net: 480, min: 30 });
  await d.page.reload(); await eq('opened again', d.title, 'Week 5 Day A'); same('second opening changes nothing', await d.stored(), once);

  await d.hero.getByRole('link', { name: 'Week 5 Day A' }).tap(); await eq('its own lifts', () => d.lift('Snatch from floor'), 'Snatch from floor 3×2 @ 62% · 120 lb RPE 5'); await eq('its tick', d.done, '1 of 12 done');
  await d.main.getByText(DIFFERS).waitFor(); await d.button('Reset to the plan').tap();
  await eq('new plan', () => d.lift('Snatch from floor'), 'Snatch from floor 3×2 @ 72% · 135 lb RPE 5.5'); same('differs line', await d.main.getByText(DIFFERS).count(), 0);
  await d.button('Undo').tap(); await eq('reset can be undone', async () => (await d.stored()).workouts.length, 3);

  await d.session(4, 'A'); await eq('finished session', () => d.lift('Snatch from floor'), 'Snatch from floor 5×2 @ 73% · 140 lb RPE 7'); same('no differs line on a finished one', await d.main.getByText(DIFFERS).count(), 0);
  same('its notes', await d.main.getByLabel('Session notes').inputValue(), 'Third pull late'); await eq('its time', d.timer, '55:00');
  await d.openPlan(); await d.week(4); await eq('week 4', d.coreDone, '1 of 3 core done'); ok(/Completed Dec 22/.test(await d.region(HERO).innerText()), 'the date of the finished session is lost');
  ok(/280 lb/.test(await d.region('Week 4 Day D').innerText()), 'the deadlift does not use 400 lb');

  const b = await t.device(); await b.open('#/settings'); await b.importFile('old.json', JSON.stringify({ app: 'barbell-tracker', exportedAt: '2026-12-23T18:00:00.000Z', ...old }));
  await b.page.getByRole('status').filter({ hasText: 'Backup imported' }).waitFor(); same('imported file', await intact(b, 'imported'), once);
  return '3 workouts, 2 entries, 4 maxes and the pick kept; deadlift 400; an old week 5 session keeps 62% until it is reset to 72%; same from a backup file';
});

check('46 The offline cache holds every file of the app and replaces the old one', async t => {
  const files = async dir => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(e => (e.isDirectory() ? files(path.join(dir, e.name)) : path.join(dir, e.name))))).flat();
  const want = ['', ...(await files(APP)).map(f => path.relative(APP, f)).filter(f => !['sw.js', '.nojekyll', '.DS_Store'].includes(f))].sort();
  const d = await t.device(); await d.open('manifest.json'); // the same site, before the app and its worker
  await d.page.evaluate(async () => { for (const n of ['barbell-cache-v1', 'barbell-cache-v2', 'someone-else']) await (await caches.open(n)).put('x', new Response('old')); });
  await d.open(); await eq('caches', () => d.page.evaluate(async () => (await caches.keys()).sort()), [CACHE, 'someone-else'], 12_000);
  const held = await d.page.evaluate(async ([name, base]) => (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname.slice(base.length)).sort(), [CACHE, BASE]);
  same('files', held, want);
  return `${CACHE} holds ${held.length} entries: ${held.map(f => f || './').join(', ')}`;
});

/* Banned words are put together from halves, or this file would match itself. */
const word = (halves, flags = 'i') => new RegExp(`\\b(${halves.map(h => h.join('')).join('|')})\\b`, flags);
const DAYS = word([['sun', 'day'], ['mon', 'day'], ['tues', 'day'], ['wednes', 'day'], ['thurs', 'day'], ['fri', 'day'], ['satur', 'day']].map(([a, b]) => [a, `${b}s?`]));
const DAYS_SHORT = word([['S', 'un'], ['M', 'on'], ['T', 'ues?'], ['W', 'ed'], ['T', 'hu(?:rs?)?'], ['F', 'ri'], ['S', 'at']], '');
const STUDIO = word([['free', 'style'], ['spri', 'nts?'], ['ri', 'des?'], ['ri', 'ding']]);
const STUDIO_CLASS = word([['cla', 'ss'], ['cla', 'sses']]);

check('47 No weekday names or studio words on any screen of the plan', async t => {
  const d = await t.device(), hits = []; let screens = 0;
  const read = async where => { screens++; const s = (await d.page.locator('body').innerText()).replace(/\s+/g, ' '); for (const re of [DAYS, DAYS_SHORT, STUDIO, STUDIO_CLASS]) { const m = s.match(re); if (m) hits.push(`${where}: ...${s.slice(Math.max(0, m.index - 30), m.index + 30)}...`); } };
  await d.session(4, 'A'); await d.set('Snatch from floor', 1).tap(); await d.status('Completed'); await d.ctx.clock.fastForward(10_000); // a session with a date
  await read('Detail of a finished session');
  await d.tab('Workouts'); await d.main.getByRole('link', { name: HERO }).first().waitFor(); await read('Workouts');
  await d.open('#/settings'); await read('Settings');
  await d.openPlan();
  for (let week = 1; week <= 14; week++) { await d.week(week); await read(`Plan week ${week}`); }
  for (let week = 1; week <= 14; week++) for (const day of daysOf(week)) {
    await d.session(week, day); await d.main.getByRole('button', { name: /warm-up|hinge prep/ }).first().tap(); await d.main.getByRole('region', { name: 'Warm-up', exact: true }).waitFor(); await read(`Detail Week ${week} Day ${day}`);
  }
  ok(!hits.length, hits.slice(0, 6).join(' | '));
  return `${screens} screens: Workouts, Settings, 14 plan weeks, ${SESSIONS} Details with the warm-up open, one of them finished today`;
});

if (OLD) check('34 A phone with the version 1 app and its service worker gets the new one', async t => {
  const worker = d => d.page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return { controller: navigator.serviceWorker.controller?.state, waiting: !!(r.waiting || r.installing), caches: await caches.keys() }; });
  const seen = []; let last;
  for (const slow of [{ 'index.html': 4000 }, { 'app.js': 4000 }, {}]) { // over 2.5 s, the old worker answers with its old copy of that file
    t.server.root = OLD; t.server.slow = {};
    const d = await t.device({ time: new Date('2026-12-21T18:00:00-08:00').getTime() }); await d.open(); await eq('old app', d.title, V1_HERO);
    await eq('old worker', () => worker(d), { controller: 'activated', waiting: false, caches: ['barbell-cache-v1'] });
    await d.set('Snatch', 1).tap(); await d.page.reload(); await eq('old app from its worker', d.done, '1 of 12 done');
    t.server.root = APP; t.server.slow = slow;
    await d.page.reload(); await d.main.getByRole('heading').first().waitFor();
    seen.push(`${Object.keys(slow)[0] || 'normal'}: first ${await d.title()}`);
    if (!slow['app.js']) await eq('new app at once', d.title, HERO);
    ok(!d.problems.length, d.problems.join(' | '));
    await eq('new worker', () => worker(d), { controller: 'activated', waiting: false, caches: [CACHE] }, 15_000);
    t.server.slow = {}; await d.page.reload(); await eq('new app', d.title, HERO); await eq('its lifts', () => heroLifts(d), WEEK4A);
    await d.tab('Workouts'); await d.main.getByRole('link', { name: V1_HERO }).waitFor(); ok(!d.problems.length, d.problems.join(' | '));
    last = d;
  }
  await t.server.stop();
  await last.page.reload(); await last.tab('Today'); await eq('offline', last.title, HERO); await eq('offline lifts', () => heroLifts(last), WEEK4A);
  await last.openPlan(); await last.week(14); await eq('offline test week', async () => rowsIn(await last.region('Week 14 Day B').innerText()).length, 6);
  const other = last.problems.filter(p => !/^request failed|^console: (Failed to load resource|.*(Could not connect|network))/i.test(p)); ok(!other.length, other.join(' | '));
  last.problems.length = 0;
  return `${seen.join('; ')}; then offline`;
});

/* ---------- Pale Glass: the backdrop, the photo and the sliders, in both engines ---------- */
let chromeRun;
/** The installed Google Chrome, opened once. */
const chrome = () => (chromeRun ??= chromium.launch({ channel: 'chrome', timeout: 30_000 }).catch(e => { throw new Skip(`Google Chrome did not open: ${e.message.split('\n')[0]}`); }));
const ENGINES = { WebKit: async () => browser, Chrome: chrome };
const inEach = (name, fn) => { for (const [title, open] of Object.entries(ENGINES)) check(`${name} (${title})`, async t => fn({ ...t, engine: title, device: async o => t.device({ ...o, engine: await open() }) })); };

/** A made-up photo that exists only in memory. `dark`: a black sky, vivid blobs and hard stripes. `turned`: red left, blue right, with EXIF saying rotate 90° clockwise. */
async function madePhoto(d, kind) {
  const bytes = Buffer.from(await d.page.evaluate(async kind => {
    const c = Object.assign(document.createElement('canvas'), kind === 'turned' ? { width: 1200, height: 800 } : { width: 3024, height: 4032 }), g = c.getContext('2d'), { width: w, height: h } = c;
    if (kind === 'turned') { g.fillStyle = '#e00000'; g.fillRect(0, 0, w / 2, h); g.fillStyle = '#0000e0'; g.fillRect(w / 2, 0, w / 2, h); }
    else {
      g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
      for (const [x, y, r, colour] of [[.85, .1, .3, '#ff0066'], [.2, .42, .35, '#0033ff'], [.8, .6, .35, '#ff5a00'], [.25, .85, .3, '#00c853']]) {
        const b = g.createRadialGradient(x * w, y * h, 0, x * w, y * h, r * w); b.addColorStop(0, colour); b.addColorStop(1, 'transparent'); g.fillStyle = b; g.fillRect(0, 0, w, h);
      }
      g.fillStyle = '#fff'; for (let x = 0; x < w; x += 240) g.fillRect(x, h * .5, 60, h * .12);
    }
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .95));
    return new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result.split(',')[1]); f.readAsDataURL(blob); });
  }, kind), 'base64');
  if (kind !== 'turned') return bytes;
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010006000000000000', 'hex'), exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]), size = Buffer.alloc(2); size.writeUInt16BE(exif.length + 2);
  return Buffer.concat([bytes.subarray(0, 2), Buffer.from('ffe1', 'hex'), size, exif, bytes.subarray(2)]);
}
const pickPhoto = async (d, buffer, name = 'made-up.jpg') => {
  const [chooser] = await Promise.all([d.page.waitForEvent('filechooser'), d.button(/^(Choose|Change) photo$/).tap()]);
  await chooser.setFiles({ name, mimeType: 'image/jpeg', buffer });
};
const hasImage = d => d.page.locator('#bg img').count();
const usePhoto = async (d, kind = 'dark') => { await d.open('#/settings'); await pickPhoto(d, await madePhoto(d, kind)); await eq('photo shown', () => hasImage(d), 1, 10_000); };
const look = d => d.page.evaluate(k => JSON.parse(localStorage.getItem(k)), LOOK_KEY);
const cssVars = d => d.page.evaluate(() => { const s = getComputedStyle(document.documentElement); return ['--glass-blur', '--glass-alpha', '--bg-pos-y'].map(k => s.getPropertyValue(k).trim()); });
const slide = (d, label, v) => d.main.getByRole('slider', { name: label }).fill(String(v));
/** What the photo store holds, read past the app. */
const inStore = d => d.page.evaluate(() => new Promise((done, fail) => {
  const open = indexedDB.open('barbell-appearance', 1); open.onerror = () => fail(open.error);
  open.onsuccess = () => { const get = open.result.transaction('bg').objectStore('bg').get('photo'); get.onsuccess = async () => {
    open.result.close(); if (!get.result) return done(null);
    const { type, bytes } = get.result, b = await createImageBitmap(new Blob([bytes], { type })); done({ type, kb: Math.round(bytes.byteLength / 1024), size: `${b.width}x${b.height}` });
  }; };
}));
/** Reads screenshots in a page of its own, so the app's pixels are what was painted and not what the CSS says. */
async function lab(d) {
  const page = await d.ctx.newPage();
  await page.evaluate(() => {
    window.pixels = async b64 => { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode(); const c = Object.assign(document.createElement('canvas'), { width: i.width, height: i.height }), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(i, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
    const lin = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    window.light = (r, g, b) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b);
  });
  return page;
}
const snap = async d => (await d.page.screenshot({ animations: 'disabled' })).toString('base64');

/** Contrast of every visible text against the pixels really painted behind and right beside its letters: the worst pixel counts.
    One screenshot has the text and one does not. Where they differ is a letter. Shadows stay in both. */
async function contrast(d, page, layer) {
  const items = await d.page.evaluate(layer => {
    const probe = document.body.appendChild(document.createElement('i')); probe.style.color = 'var(--ink-3)'; const faint = getComputedStyle(probe).color; probe.remove();
    const root = document.querySelector(layer), out = [], head = root.querySelector('.sheet-head')?.getBoundingClientRect().bottom ?? 0;
    const add = (el, r, text, colour) => {
      if (r.width < 2 || r.height < 2 || r.top < 0 || r.bottom > innerHeight || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest('.slide:has(:disabled)')) return;
      if (!el.closest('.sheet-head') && r.top < head) return;
      const where = layer !== 'main' ? layer : el.closest('.top, main > .back') ? 'header' : !el.closest('.card, .loose') ? 'on the backdrop' : el.closest('button, input, select, textarea, .badge, .notice, .tag, .seg') ? 'controls' : 'panels';
      out.push({ where, text: text.trim().replace(/\s+/g, ' ').slice(0, 30), box: [r.left, r.top, r.width, r.height], colour: colour.match(/[\d.]+/g).slice(0, 3).map(Number) });
    };
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const el = n.parentElement; if (!n.data.trim() || el.closest('option, datalist')) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      for (const r of range.getClientRects()) add(el, r, n.data, getComputedStyle(el).color);
    }
    for (const el of root.querySelectorAll('input:not([type=range]), select, textarea')) add(el, el.getBoundingClientRect(), el.value || el.placeholder || '', el.value || el.tagName === 'SELECT' ? getComputedStyle(el).color : faint);
    return out;
  }, layer);
  const aside = layer === 'main' ? await d.page.addStyleTag({ content: '.tabs, #toast { visibility: hidden !important; }' }) : null, withText = await snap(d);
  const blank = await d.page.addStyleTag({ content: `${layer} *, ${layer} *::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; }` }), without = await snap(d);
  for (const tag of [blank, aside]) await tag?.evaluate(e => e.remove());
  return page.evaluate(async ([a, b, items]) => {
    const A = await pixels(a), B = await pixels(b), W = A.width, H = A.height;
    const letter = (x, y) => { if (x < 0 || y < 0 || x >= W || y >= H) return false; const i = (y * W + x) * 4; return Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) > 90; };
    return items.map(({ where, text, box, colour }) => {
      const [x0, y0, w, h] = box.map(v => Math.round(v * 2)), ink = light(...colour); let ratio = 99;
      for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
        if (![[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([p, q]) => letter(x + p, y + q))) continue;
        const i = (y * W + x) * 4, back = light(B.data[i], B.data[i + 1], B.data[i + 2]);
        ratio = Math.min(ratio, (Math.max(ink, back) + .05) / (Math.min(ink, back) + .05));
      }
      return { where, text, ratio };
    }).filter(r => r.ratio < 99);
  }, [withText, without, items]);
}
/** Every kind of screen, scrolled from top to bottom, plus both sheets and the tab bar. */
async function worstContrast(d) {
  const page = await lab(d), all = [], note = async (screen, layer) => all.push(...(await contrast(d, page, layer)).map(r => ({ ...r, screen })));
  const down = async screen => {
    for (let y = 0; ; y += 600) { const at = await d.page.evaluate(y => { scrollTo(0, y); return [scrollY, document.documentElement.scrollHeight - innerHeight]; }, y); await note(screen, 'main'); await note(screen, '.tabs'); if (at[0] >= at[1] - 1) return; }
  };
  await d.open(); await d.quick('Meal', 'Eggs', 420); await d.set('Snatch from floor', 1).tap(); await d.status('Live'); await d.ctx.clock.fastForward(10_000);
  await down('Today');
  await d.button('+ Meal').tap(); await d.sheet.waitFor(); await d.button('Add', d.sheet).tap(); await note('meal sheet', 'dialog'); await d.button('Cancel', d.sheet).tap();
  await d.button('Edit', d.hero).tap(); await d.sheet.waitFor(); await note('editor', 'dialog'); await d.button('Cancel', d.sheet).tap();
  await d.session(4, 'A'); await d.main.getByLabel('Pain (0–10)').selectOption('4'); await d.main.getByRole('button', { name: /warm-up/ }).tap(); await down('Workout Detail');
  await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await down('Workouts');
  await d.openPlan(); await d.week(4); await down('Plan');
  await d.tab('Log'); await d.button('Log meal').waitFor(); await down('Log');
  await d.open('#/settings'); await d.button('Reset sliders').waitFor(); await down('Settings');
  await page.close();
  const worst = {}; for (const r of all) if (!(r.ratio >= worst[r.where]?.ratio)) worst[r.where] = r;
  return { count: all.length, worst, low: all.filter(r => r.ratio < 4.5) };
}
const spelled = ({ count, worst }) => `${count} texts; worst ${Object.entries(worst).map(([where, r]) => `${where} ${r.ratio.toFixed(2)} ("${DAYS.test(r.text) ? 'the date' : r.text}", ${r.screen})`).join(', ')}`;
const legible = async d => { const r = await worstContrast(d); ok(r.count > 300, `only ${r.count} texts were measured`); ok(!r.low.length, `${r.low.length} under 4.5: ${[...new Set(r.low.sort((a, b) => a.ratio - b.ratio).map(l => `${l.ratio.toFixed(2)} ${l.where} "${l.text}" on ${l.screen}`))].slice(0, 30).join(' | ')}; ${spelled(r)}`); return spelled(r); };

const SCREENS = [['today', '#/today'], ['plan', '#/plan/4'], ['workout-detail', '#/workout/plan-w4-a'], ['log', '#/log'], ['settings', '#/settings']];
const keepShot = async (d, name) => { await mkdir(PHOTO_OUT, { recursive: true }); await d.page.screenshot({ path: path.join(PHOTO_OUT, name), animations: 'disabled' }); };

inEach('48 Pale Glass is the look on a light and a dark phone, edge to edge', async t => {
  const light = await t.device(), dark = await t.device({ colorScheme: 'dark' }), page = await lab(light); let n = 0;
  for (const [name, hash] of SCREENS) {
    const shots = [];
    for (const d of [light, dark]) { await d.open(hash); await d.main.getByRole('heading').first().waitFor(); shots.push(await snap(d)); }
    const apart = await page.evaluate(async ([a, b]) => { const A = (await pixels(a)).data, B = (await pixels(b)).data; let m = 0; for (let i = 0; i < A.length; i++) m = Math.max(m, Math.abs(A[i] - B[i])); return m; }, shots);
    ok(apart <= 2, `${name} differs by ${apart} of 255 on a dark phone`); n++;
    const wide = await light.page.evaluate(() => document.documentElement.scrollWidth); ok(wide === 390, `${name} is ${wide} px wide`);
    await keepShot(light, `${t.engine}-${name}.png`.toLowerCase());
  }
  const s = await light.page.evaluate(() => { const b = document.querySelector('#bg'), r = b.getBoundingClientRect(), css = getComputedStyle(b); return { box: [r.x, r.y, r.width, r.height], css: [css.position, css.zIndex, css.pointerEvents], theme: [...document.querySelectorAll('meta[name=theme-color]')].map(m => m.content), images: document.images.length, glass: ['.card', '.tabs'].map(q => getComputedStyle(document.querySelector(q)).backdropFilter) }; });
  same('backdrop', s, { box: [0, 0, 390, 844], css: ['fixed', '-1', 'none'], theme: ['#d9e2ee'], images: 0, glass: Array(2).fill('blur(10px) saturate(1.35)') });
  return `${n} screens the same on both, 390 px wide; the backdrop covers 390x844`;
});

inEach('49 Sliders change the glass live, are kept, and never touch the workouts', async t => {
  const d = await t.device(); await d.open(); await d.set('Snatch from floor', 1).tap(); await d.open('#/settings');
  const raw = () => d.page.evaluate(k => localStorage.getItem(k), KEY), before = await raw(), labels = () => d.main.locator('.slide output').allInnerTexts();
  same('defaults', [await cssVars(d), await labels(), await look(d)], [['10px', '0.6', '50%'], ['10 px', '60%', '50%'], null]);
  ok(await d.main.getByRole('slider', { name: 'Photo position' }).isDisabled(), 'the position slider works without a photo');
  const glass = () => d.main.locator('.card').first().evaluate(e => { const s = getComputedStyle(e); return [s.backdropFilter, s.backgroundColor]; });
  await slide(d, 'Blur', 24); await slide(d, 'Panel opacity', 85);
  const want = [['24px', '0.85', '50%'], ['24 px', '85%', '50%']]; same('live', [await cssVars(d), await labels()], want);
  same('panel', await glass(), ['blur(24px) saturate(1.35)', 'rgba(255, 255, 255, 0.85)']);
  await d.page.reload(); await eq('after reload', async () => [await cssVars(d), await labels()], want); await eq('the panel after reload', glass, ['blur(24px) saturate(1.35)', 'rgba(255, 255, 255, 0.85)']);
  same('stored', await look(d), { blur: 24, opacity: 85, posY: 50, hasPhoto: false });
  await d.button('Reset sliders').tap(); same('reset', await cssVars(d), ['10px', '0.6', '50%']);
  // A real drag, not a set value.
  const box = await d.main.getByRole('slider', { name: 'Blur' }).boundingBox(); await d.page.mouse.move(box.x + box.width * 10 / 28, box.y + 22); await d.page.mouse.down(); await d.page.mouse.move(box.x + box.width - 2, box.y + 22, { steps: 5 }); await d.page.mouse.up();
  await eq('dragged to the end', async () => (await labels())[0], '28 px');
  for (const [bad, vars] of [['{"blur":999,"opacity":-5,"posY":"x","hasPhoto":"yes"}', ['28px', '0.4', '50%']], ['not JSON', ['10px', '0.6', '50%']], ['null', ['10px', '0.6', '50%']], ['[]', ['10px', '0.6', '50%']]]) {
    await d.page.evaluate(([k, v]) => localStorage.setItem(k, v), [LOOK_KEY, bad]); await d.page.reload(); await eq(`stored ${bad}`, () => cssVars(d), vars);
  }
  ok(await raw() === before, 'the workout record changed'); await d.tab('Today'); await eq('sets', d.done, `1 of ${SETS} done`);
  return 'blur 24, opacity 85 live and after reload; dragged to 28; reset; bad stored values fall back; the workout record is byte for byte the same';
});

/** Counts object URLs that were made and not given back. */
const countUrls = () => { window.urls = new Set(); const make = URL.createObjectURL, drop = URL.revokeObjectURL; URL.createObjectURL = b => { const u = make.call(URL, b); urls.add(u); return u; }; URL.revokeObjectURL = u => { urls.delete(u); drop.call(URL, u); }; };

inEach('50 A chosen photo stays on the phone, fills the screen, survives a reload and can be removed', async t => {
  const d = await t.device({ init: countUrls }), page = await lab(d), sent = []; d.page.on('request', r => r.method() !== 'GET' && sent.push(r.url()));
  await d.open(); await d.set('Snatch from floor', 1).tap(); await d.open('#/settings');
  const raw = () => d.page.evaluate(k => localStorage.getItem(k), KEY), before = await raw(), urls = () => d.page.evaluate(() => window.urls.size), plain = await snap(d);
  await d.main.getByLabel(/^Snatch/).fill('199'); // typed and not saved
  ok(!await d.button('Remove photo').isVisible(), 'Remove photo is offered without a photo');
  const big = await madePhoto(d, 'dark'); await pickPhoto(d, big); await eq('shown', () => hasImage(d), 1, 10_000); await d.button('Remove photo').waitFor(); await d.button('Change photo').waitFor();
  ok(await d.main.getByLabel(/^Snatch/).inputValue() === '199', 'choosing a photo wiped a half-typed max');
  const held = await inStore(d); same('stored size', [held.type, held.size], ['image/jpeg', '1200x1600']);
  // Corners of the screen: beside the header, in the gutter, and under the tab bar.
  const far = async () => page.evaluate(async ([a, b]) => { const A = await pixels(a), B = await pixels(b); return Object.fromEntries([['header', 700, 30], ['gutter', 10, 900], ['tab bar', 60, 1670], ['panel', 400, 262]].map(([k, x, y]) => { const i = (y * A.width + x) * 4; return [k, Math.max(...[0, 1, 2].map(c => Math.abs(A.data[i + c] - B.data[i + c])))]; })); }, [plain, await snap(d)]);
  const seen = await far(); for (const [k, v] of Object.entries(seen)) ok(v > 25, `the photo does not show at the ${k}: ${JSON.stringify(seen)}`);
  same('image box', await d.page.locator('#bg img').evaluate(e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return [r.x, r.y, r.width, r.height, s.objectFit, s.objectPosition]; }), [0, 0, 390, 844, 'cover', '50% 50%']);
  await d.page.reload(); await eq('after reload', () => hasImage(d), 1); await eq('object URLs', urls, 1);

  const stripes = async () => { await d.open('#/log'); await d.button('Log meal').waitFor(); return snap(d); }, middle = await stripes(), seenAt = {};
  for (const y of [0, 100]) {
    await d.open('#/settings'); await slide(d, 'Photo position', y); const box = await d.page.locator('#bg img').evaluate(e => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom - innerHeight)]; });
    ok(await stripes() !== middle, `position ${y}% moved nothing`); seenAt[y] = box;
  }
  ok(seenAt[0][0] === 0 && seenAt[0][1] > 100 && seenAt[100][1] === 0 && seenAt[100][0] < -100, `position does not reach the ends: ${JSON.stringify(seenAt)}`);
  await d.page.reload(); await eq('position after reload', async () => (await look(d)).posY, 100);

  await d.open('#/settings'); await d.button('Reset sliders').tap(); await eq('Reset sliders keeps the photo', () => hasImage(d), 1); await eq('photo flag', async () => (await look(d)).hasPhoto, true);
  await pickPhoto(d, Buffer.from('this is no photo')); await d.main.getByRole('status').filter({ hasText: "couldn't be opened" }).waitFor(); same('after a bad file', [await hasImage(d), await inStore(d)], [1, held]);
  await pickPhoto(d, await madePhoto(d, 'turned')); await eq('changed', async () => (await inStore(d)).size, '800x1200', 10_000); await d.button('Change photo').and(d.page.locator(':enabled')).waitFor(); await eq('object URLs after a change', urls, 1);
  const turned = await d.page.locator('#bg img').evaluate(e => { const c = Object.assign(document.createElement('canvas'), { width: 2, height: 2 }), g = c.getContext('2d'); g.drawImage(e, 0, 0, 2, 2); return [[0, 0], [0, 1]].map(p => { const [r, , b] = g.getImageData(...p, 1, 1).data; return r > b ? 'red' : 'blue'; }); });
  same('EXIF orientation, top then bottom', turned, ['red', 'blue']);

  await d.button('Remove photo').tap(); await eq('removed', () => hasImage(d), 0); same('store and URLs', [await inStore(d), await urls(), (await look(d)).hasPhoto], [null, 0, false]);
  await d.page.reload(); await eq('still removed after reload', () => hasImage(d), 0); await d.button('Choose photo').waitFor(); await d.page.evaluate(() => scrollTo(0, 0)); same('back to the gradient', await page.evaluate(async ([a, b]) => { const A = (await pixels(a)).data, B = (await pixels(b)).data; return Math.max(...[700 + 30 * 780, 10 + 900 * 780].map(i => Math.abs(A[i * 4] - B[i * 4]))) <= 2; }, [plain, await snap(d)]), true);
  ok(await raw() === before, 'the workout record changed'); ok(!sent.length, `sent something: ${sent}`);
  return `${Math.round(big.length / 1024)} KB 3024x4032 kept as ${held.kb} KB ${held.size}; seen at ${Object.keys(seen).join(', ')}; position 0 and 100% reach the edges; EXIF turned; a bad file changes nothing; 1 object URL with a photo, 0 after; nothing sent`;
});

inEach('51 Without IndexedDB, or with the photo gone from it, the app says so and carries on', async t => {
  const none = await t.device({ init: () => Object.defineProperty(window, 'indexedDB', { value: undefined }) }); await none.open('#/settings');
  await pickPhoto(none, await madePhoto(none, 'turned')); const note = none.main.getByRole('status').filter({ hasText: "couldn't store" }); await note.waitFor(); same('no photo', [await hasImage(none), await look(none)], [0, null]); await none.button('Choose photo').waitFor();
  await none.page.evaluate(k => localStorage.setItem(k, '{"hasPhoto":true}'), LOOK_KEY); await none.page.reload(); await none.main.getByRole('status').filter({ hasText: "couldn't be loaded" }).waitFor(); await none.tab('Today'); await eq('app runs', none.title, HERO);
  const lost = await t.device(); await usePhoto(lost, 'turned'); await lost.page.evaluate(() => new Promise(r => { const o = indexedDB.open('barbell-appearance'); o.onsuccess = () => { const tx = o.result.transaction('bg', 'readwrite'); tx.objectStore('bg').clear(); tx.oncomplete = () => { o.result.close(); r(); }; }; }));
  await lost.page.reload(); await eq('flag cleared', async () => (await look(lost)).hasPhoto, false); await lost.button('Choose photo').waitFor();
  return `"${await (async () => { await none.open('#/settings'); await pickPhoto(none, await madePhoto(none, 'turned')); await note.waitFor(); return note.innerText(); })()}"; a missing photo falls back to the gradient`;
});

inEach('52 Text is at least 4.5:1 on the default backdrop', async t => legible(await t.device()));
inEach('53 Text is at least 4.5:1 over a black and vivid photo', async t => {
  const d = await t.device(); await usePhoto(d);
  for (const [name, hash] of SCREENS) { await d.open(hash); await d.main.getByRole('heading').first().waitFor(); await keepShot(d, `${t.engine}-photo-${name}.png`.toLowerCase()); }
  await d.open('#/settings'); await d.main.getByRole('region', { name: 'Background' }).evaluate(e => e.scrollIntoView({ block: 'center' })); await keepShot(d, `${t.engine}-photo-background-controls.png`.toLowerCase());
  await d.open(); await d.button('+ Meal').waitFor(); await d.button('+ Meal').tap(); await d.sheet.waitFor(); await keepShot(d, `${t.engine}-photo-sheet.png`.toLowerCase());
  return legible(d);
});

inEach('54 The blur is really painted', async t => {
  const d = await t.device(); await usePhoto(d); const page = await lab(d), steps = {};
  // One empty panel over the hard stripes. The steepest step between neighbouring pixels says how sharp they still are.
  await d.page.evaluate(() => { document.querySelector('main').innerHTML = '<section class="card" style="position:fixed;left:40px;top:440px;width:310px;height:70px;margin:0"></section>'; });
  for (const blur of [0, 10, 28]) {
    await d.page.evaluate(b => document.documentElement.style.setProperty('--glass-blur', `${b}px`), blur);
    steps[blur] = await page.evaluate(async a => { const A = await pixels(a); let m = 0; for (let x = 120; x < 660; x++) { const i = (950 * A.width + x) * 4; m = Math.max(m, Math.abs(A.data[i + 1] - A.data[i + 5])); } return m; }, await snap(d));
  }
  if (t.engine === 'WebKit' && steps[28] === steps[0]) throw new Skip(`Playwright's WebKit accepts backdrop-filter but does not paint it: steepest step ${JSON.stringify(steps)} at 0, 10 and 28 px`);
  ok(steps[0] > 30 && steps[10] < steps[0] / 3 && steps[28] <= steps[10], `not blurred: steepest step ${JSON.stringify(steps)}`);
  return `steepest step between pixels in a panel over hard stripes: ${Object.entries(steps).map(([b, v]) => `${v} at ${b} px`).join(', ')}`;
});

if (OUT) check('21 Screenshots', async t => {
  const files = [], shot = async (d, name) => { files.push(name); await d.page.screenshot({ path: path.join(OUT, name), animations: 'disabled' }); };
  const settle = async d => { await d.ctx.clock.fastForward(7000); await d.page.getByRole('status').filter({ visible: true }).waitFor({ state: 'hidden' }); };
  const full = async (d, name) => { // a screen as tall as the page, so the fixed tab bar covers nothing
    await d.page.setViewportSize({ width: 390, height: await d.page.evaluate(() => document.documentElement.scrollHeight) }); await shot(d, name); await d.page.setViewportSize({ width: 390, height: 844 });
  };
  const top = d => d.page.evaluate(() => window.scrollTo(0, 0));
  for (const colorScheme of ['light', 'dark']) {
    const d = await t.device({ colorScheme }), name = view => `${view}-${colorScheme}.png`; await d.open();
    await d.quick('Meal', 'Chicken & rice bowl', 650); await d.quick('Meal', 'Eggs & oats', 480); await d.quick('Burn', 'Walk', 130, 30);
    for (const n of [1, 2]) await d.set('Snatch from floor', n).tap();
    await settle(d); await top(d); await shot(d, name('today')); await full(d, name('today-full'));
    await d.openPlan(); await d.week(4); await full(d, name('plan-week-4')); await d.week(14); await full(d, name('plan-week-14'));
    await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await full(d, name('workouts'));
    await d.tab('Log'); await d.button('Training note').tap(); await d.button('Jerk lockout solid').tap(); await d.button('Meal', d.main).tap(); await settle(d); await top(d); await shot(d, name('log'));
    await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap(); await d.button('Save maxes').waitFor(); await shot(d, name('maxes')); await d.main.getByRole('region', { name: 'Background' }).evaluate(e => e.scrollIntoView({ block: 'center' })); await shot(d, name('background')); await top(d);
    await d.tab('Today'); await d.hero.getByRole('link', { name: HERO }).tap(); await eq('Detail', d.h1, HERO); await shot(d, name('workout-detail'));
    for (const [z, m] of [['Gray', 10], ['Blue', 20], ['Green', 30], ['Yellow', 25], ['Red', 5]]) await d.main.getByLabel(`${z} zone minutes`).fill(String(m));
    for (const [k, v] of [['MEPs', '260'], ['Avg HR', '131'], ['Peak HR', '176'], ['Session notes', 'Snatch bar path good. Jerk lockout solid.']]) await d.main.getByLabel(k).fill(v);
    await d.main.getByLabel('Readiness (1–5)').selectOption('4'); await d.main.getByLabel('Pain (0–10)').selectOption('4'); await d.main.getByLabel('Back squat missed reps', { exact: true }).fill('1');
    await d.main.getByLabel('Session notes').evaluate(e => document.activeElement.blur());
    await d.main.getByRole('region', { name: 'How you feel' }).evaluate(e => e.scrollIntoView({ block: 'start' })); await shot(d, name('how-you-feel'));
    await d.session(12, 'A'); await d.main.getByRole('button', { name: /warm-up/ }).tap(); await d.main.getByRole('region', { name: 'Warm-up', exact: true }).waitFor(); await top(d); await full(d, name('warm-up'));
    await d.session(4, 'D'); await top(d); await shot(d, name('day-d'));
  }
  return `saved ${files.length} files to verification/`;
});

check('33 Nothing personal in any tracked or new file', async () => {
  const run = (cmd, ...args) => promisify(execFile)(cmd, args, { cwd: ROOT, maxBuffer: 1e8 }).then(r => r.stdout, () => '');
  // The owner's own names come from this machine, so they are never written down here.
  const owner = [...(await run('git', 'config', 'user.name')).trim().split(/\s+/), (await run('git', 'config', 'user.email')).trim(), os.userInfo().username].filter(s => s.length > 1);
  const words = [DAYS, DAYS_SHORT, STUDIO, /[\w.+-]+@[a-z\d-]+\.[a-z]{2,}/i,
    ...owner.map(s => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)), word([['Cole', 'man'], ['Be', 'll'], ['Burge', 'ner']], ''),
    ...[['body', '.?weight'], ['wai', 'st'], ['fat', '.?loss'], ['review', ':'], ['re-', 'measure'], ['tell', ' me\\b'], ["wasn't", ' logged'], ['\\binj', 'ur'], ['\\bsur', 'gery'], ['tend', '[io]nitis'], ['herni', 'at']].map(h => new RegExp(h.join(''), 'i'))];
  const code = /[.#]?\bclass(Name|List)?\s*=|\bclass\s*[.'"]|\bclass (\w+ )?extends\b|\bclass \{|\.class\b/g; // markup and JavaScript, not studio talk
  const list = [...new Set((await run('git', 'ls-files', '-co', '--exclude-standard')).split('\n').filter(Boolean))], hits = [], chunks = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'sBIT', 'sRGB', 'pHYs', 'gAMA', 'cHRM', 'iCCP', 'bKGD']);
  ok(list.length > 20 && list.includes('docs/plan.js'), `git listed ${list.length} files`); ok(!list.some(f => f.startsWith('reference/')), 'reference/ would be committed');
  for (const f of list) {
    // A full run is about to replace the report, so read the new one.
    const raw = OUT && f === 'verification/report.txt' ? Buffer.from(lines.join('\n')) : await readFile(path.join(ROOT, f)).catch(() => null);
    if (!raw) continue; // deleted, not committed yet
    // WebKit writes 68 bytes of eXIf with the colour space and size of a screenshot, and nothing else.
    if (f.endsWith('.png')) { for (let at = 8; at < raw.length; at += 12 + raw.readUInt32BE(at)) { const type = raw.toString('latin1', at + 4, at + 8); if (!chunks.has(type) && !(type === 'eXIf' && raw.readUInt32BE(at) === 68)) hits.push(`${f} carries ${type} data`); } continue; }
    raw.toString('utf8').split('\n').forEach((line, i) => {
      for (const re of words) if (re.test(line)) hits.push(`${f}:${i + 1} ${line.match(re)[0]}`);
      if (STUDIO_CLASS.test(line.replace(code, ''))) hits.push(`${f}:${i + 1} ${line.replace(code, '').match(STUDIO_CLASS)[0]}`);
    });
  }
  ok(!hits.length, `${hits.length} hits: ${hits.slice(0, 12).join(', ')}`);
  return `${list.length} files, by ${words.length + 1} patterns`;
});

/* ---------- run ---------- */
const browser = await webkit.launch({ timeout: 30_000 });
const finish = async code => {
  if (OUT) await writeFile(path.join(OUT, 'report.txt'), lines.join('\n') + '\n');
  await Promise.race([Promise.all([browser.close(), chromeRun?.then(b => b.close()).catch(() => {})]), sleep(5000)]);
  process.exit(code);
};
setTimeout(() => { say('FAIL  watchdog: the run took over 15 minutes'); finish(2); }, 900_000).unref();
if (OUT) await mkdir(OUT, { recursive: true });

const digest = createHash('sha256');
for (const f of ['index.html', 'app.js', 'plan.js', 'styles.css', 'sw.js', 'manifest.json']) digest.update(await readFile(path.join(APP, f)));
say(`Barbell verify, WebKit ${browser.version()}, ${new Date().toISOString()}, app sha256 ${digest.digest('hex').slice(0, 12)}${OUT ? '' : `, serving ${APP}`}`);

const tally = { PASS: 0, FAIL: 0, SKIP: 0 };
for (const { name, fn } of checks.filter(c => ONLY.test(c.name))) {
  const server = await serve(), devices = [];
  const t = { server, device: async o => { const d = await device(browser, server, o); devices.push(d); return d; } };
  let verdict = 'PASS', seen;
  try {
    let timer;
    seen = await Promise.race([fn(t), new Promise((_, no) => { timer = setTimeout(no, CHECK_MS, new Error(`took over ${CHECK_MS / 1000} s`)); })]).finally(() => clearTimeout(timer));
    const noise = [...devices.flatMap(d => d.problems), ...server.bad];
    ok(!noise.length, `clean behaviour but errors were reported: ${noise.join(' | ')}`);
  } catch (e) {
    verdict = e instanceof Skip ? 'SKIP' : 'FAIL';
    seen = e.message.replace(/\u001b\[\d+m/g, '').split('\n').slice(0, 4).join(' ');
    const noise = [...devices.flatMap(d => d.problems), ...server.bad];
    if (noise.length && !seen.includes(noise[0])) seen += ` [also: ${noise.slice(0, 3).join(' | ')}]`;
  }
  tally[verdict]++; say(`${verdict}  ${name}: ${seen}`);
  await Promise.race([Promise.all(devices.map(d => d.ctx.close().catch(() => {}))), sleep(5000)]);
  await server.stop();
}
say(`${tally.PASS} passed, ${tally.FAIL} failed, ${tally.SKIP} skipped`);
await finish(tally.FAIL ? 1 : 0);
