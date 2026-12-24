// Proves the published app meets the brief, in WebKit at iPhone size, by touch only.
// Run: npm run verify
// VERIFY_DIR=<folder> serves another copy of the app and leaves verification/ untouched.
// VERIFY_ONLY=<regex> runs only the checks whose name matches, and leaves verification/ untouched.
// VERIFY_OLD_DIR=<folder> holds the version 1 app (git archive 813bd11 docs). It adds the upgrade check
// and records scripts/v1-state.json from that app again.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.resolve(process.env.VERIFY_DIR || path.join(ROOT, 'docs'));
const OLD = process.env.VERIFY_OLD_DIR && path.resolve(process.env.VERIFY_OLD_DIR);
const ONLY = new RegExp(process.env.VERIFY_ONLY || '');
const OUT = process.env.VERIFY_DIR || process.env.VERIFY_ONLY ? null : path.join(ROOT, 'verification');
const V1_FILE = path.join(ROOT, 'scripts/v1-state.json');
const KEY = 'barbell-tracker:v1';
const BASE = '/repo/';
const HERO = 'Week 4 Day A';
const SETS = 21; // Week 4 Day A: 5 + 3 + 3 + 4, then 2 + 2 + 2 accessory sets
const WED_10AM = new Date('2026-12-23T10:00:00-08:00').getTime(); // fixed, so weekly totals have one right answer
const CHECK_MS = 180_000;
/** [week, day, exercise, sets, reps, percent, target lb], from the spreadsheet and not from the app. */
const TARGETS = JSON.parse(await readFile(path.join(ROOT, 'scripts/plan-targets.json'), 'utf8'));
const ACCESSORIES = 164; // spreadsheet rows with sets but no percentage
const daysOf = week => (week >= 4 && week <= 12 ? ['A', 'B', 'C', 'D'] : ['A', 'B', 'C']);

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

async function device(browser, server, { width = 390, colorScheme = 'light', init, initArg, realClock = false, time = WED_10AM, state } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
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
/** Conventional deadlift uses the deadlift max. Romanian deadlift is not a percentage-max lift unless the row has a unit. */
const liftOf = (name, unit) => {
  if (/romanian|\brdl\b/i.test(name)) return unit && unit !== '%' ? unit : null;
  if (/front squat/i.test(name)) return 'front';
  if (/back squat/i.test(name)) return 'back';
  if (/snatch/i.test(name)) return 'snatch';
  if (/deadlift/i.test(name)) return 'deadlift';
  return 'cj';
};
const MAXES = { snatch: 185, cj: 230, back: 305, front: 255, deadlift: 400 };
const withMaxes = m => TARGETS.map(r => {
  const lift = liftOf(r[2]);
  ok(lift && m[lift] != null, `${r[2]} is not a percentage-max lift`);
  return [...r.slice(0, 6), nearest5(r[5], m[lift])];
});
/** Ramp rows also list each step. The percentages are in the spreadsheet's Coach Cue. */
const RAMPS = { 'Back squat: ramp': [[70, 3], [80, 2], [90, 1]], 'Front squat: ramp': [[70, 3], [80, 2], [85, 1]] };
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
    const page = textLines(await d.main.innerText()), before = n.loaded; let ramps = 0;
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
    // Nothing outside the session cards, including optional Day D, may carry a weight, except the note on rounding.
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

  const d = await t.device(); await d.ctx.clock.pauseAt(WED_10AM + 60_000); await d.open();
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
  // This week is Mon Dec 21 to Sun Dec 27. Week 3 was lifted Dec 14 to 17, so nothing counts yet.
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

  for (const [title, date] of [['Sunday Jerks', '2026-12-27'], ['Saturday Pulls', '2026-12-26']]) {
    await d.button('+ New Workout').tap();
    await d.sheet.getByLabel('Title').fill(title); await d.sheet.getByLabel('Date').fill(date);
    await d.fillLift(1, { name: 'Clean Pull' }); await d.save();
  }
  await d.page.reload();
  const upcoming = () => list('Upcoming').evaluateAll(as => as.map(a => a.innerText.match(/S\w+ (Jerks|Pulls)/)?.[0]));
  await eq('upcoming, soonest first', upcoming, ['Saturday Pulls', 'Sunday Jerks']);

  await list('Upcoming').first().tap(); await d.button("Set as today's workout").tap();
  await d.tab('Today'); await eq('hero', d.title, 'Saturday Pulls'); await d.page.reload(); await eq('hero after reload', d.title, 'Saturday Pulls');
  await d.tab('Workouts'); await eq('left in upcoming', upcoming, ['Sunday Jerks']);
  return `9 then 11 recent, 2 upcoming; week ${JSON.stringify(week)}; hero became "Saturday Pulls"`;
});

const usedApp = async d => { // leaves something in every part of the state
  await d.open(); await d.set('Snatch from floor', 1).tap(); await d.quick('Meal', 'Eggs "over easy" & toast', 420); await d.quick('Burn', 'Walk', 130, 30);
  await d.hero.getByRole('link', { name: HERO }).tap();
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
    const state = await a.stored();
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
  const day = '2026-12-23', ts = WED_10AM;
  for (const v of [1, 2]) {
    const d = await t.device(); await d.open('#/settings');
    const lift = { name: 'a', sets: 3, reps: 'a', load: evil, unit: 'a', zone: 'a', rpe: evil, cue: 'a', done: [] };
    const state = { v, todayId: 'w1', goals: { in: evil, out: evil, min: evil }, maxes: { snatch: evil, cj: evil, back: evil, front: evil },
      workouts: [{ id: 'w1', title: 'a', date: day, duration: 60, notes: 'a', status: 'scheduled', meps: evil, avgHr: evil, zones: { gray: evil, red: 5 }, lifts: [lift] },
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
    await measure('Detail');
    await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await measure('Workouts');
    await d.openPlan(); await d.week(4); await measure('Plan week 4'); await d.week(14); await measure('Plan week 14');
    await d.region('Week 14 Day A').getByRole('link').tap(); await d.main.getByLabel('Session notes').waitFor(); await measure('Detail week 14');
    await d.tab('Log'); await d.button('Log meal').waitFor(); await measure('Log meal');
    await d.button('Training note').tap(); await measure('Log note');
    await d.open('#/settings'); await d.button(/^Export/).waitFor(); await d.main.getByLabel(/^Snatch/).fill('195'); await d.main.getByLabel(/Conventional Deadlift/).fill('410'); await d.button('Save maxes').tap(); await d.button(/^Reset to 185/).waitFor(); await measure('Settings');
  }
  for (const colorScheme of ['light', 'dark']) {
    const d = await t.device({ width: 390, colorScheme }); await d.open();
    const overflow = async where => {
      await d.page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
      const r = await d.page.evaluate(() => {
        window.scrollTo(500, window.scrollY); const slid = window.scrollX; window.scrollTo(0, window.scrollY);
        return { wide: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), slid };
      });
      views++;
      if (r.wide > 390 || r.slid) problems.push(`${where} 390 ${colorScheme}: content ${r.wide} px wide, slides ${r.slid}`);
    };
    await overflow(`Today ${colorScheme}`);
    await d.openPlan(); await d.week(4); await overflow(`Plan week 4 ${colorScheme}`);
    await d.region(HERO).getByRole('link').tap(); await d.main.getByLabel('Session notes').waitFor();
    const warm = d.main.locator('summary, button').filter({ hasText: /warm-up/i }).first();
    if (await warm.count()) await warm.tap();
    await overflow(`Detail ${colorScheme}`);
    await d.open('#/settings'); await d.button(/^Export/).waitFor(); await overflow(`Settings ${colorScheme}`);
  }
  ok(!problems.length, [...new Set(problems)].join(' | '));
  return `${views} views, ${controls} controls, shortest ${shortest.toFixed(1)} px, no sideways scroll`;
});

check('14 New day starts at zero and keeps yesterday', async t => {
  const d = await t.device(); await d.open();
  await d.quick('Meal', 'Wednesday lunch', 700); await d.quick('Burn', 'Wednesday walk', 200, 30);
  const day1 = { in: 700, out: 200, net: 500, min: 30 }, zero = { in: 0, out: 0, net: 0, min: 0 };
  await d.ctx.clock.fastForward('13:58:00'); await eq('23:58, past midnight UTC', d.home, day1);
  await d.ctx.clock.fastForward('04:00'); await eq('00:02, app left open', d.home, zero);
  await d.page.reload(); await eq('00:02, reopened', d.home, zero);
  await d.tab('Log');
  for (const name of ['Wednesday lunch', 'Wednesday walk']) await d.button(`Delete ${name}`).waitFor();
  const heading = await d.main.locator('h2:has(+ section)', { hasText: 'Dec 23' }).innerText();
  ok(/700 in/.test(heading), `yesterday's heading is ${heading}`);
  await d.tab('Today'); await d.quick('Meal', 'Thursday eggs', 300); await eq('new day adds up alone', d.home, { in: 300, out: 0, net: 300, min: 0 });
  return `700/200 until midnight, then 0/0; Log still shows "${heading.replace(/\s+/g, ' ')}"`;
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

check('23 All 175 weights on the plan and on 51 Workout Details', async t => {
  same('TARGETS length', TARGETS.length, 175);
  same('Romanian deadlift is not a percentage-max lift', liftOf('Romanian deadlift (hamstrings)'), null);
  same('conventional deadlift uses the deadlift max', liftOf('Conventional deadlift from floor'), 'deadlift');
  same('my rounding against the spreadsheet', withMaxes(MAXES), TARGETS);
  const d = await t.device(); await d.open();
  await d.openPlan(); await d.week(4);
  const lbs = async day => rowsIn(await d.region(`Week 4 Day ${day}`).innerText()).flatMap(r => r[1].match(/(\d+) lb/)?.[1] ?? []).join('/');
  same('Week 4 Day B and C', [await lbs('B'), await lbs('C')], ['170/170/205/185', '140/175/175/215']);
  const n = await planMatches(d, MAXES, true);
  same('rows counted', n, { loaded: 175, light: ACCESSORIES, pages: 51, loadedOnDetail: 175, lightOnDetail: ACCESSORIES });
  return `${n.loaded} weights on 14 weeks, ${n.loadedOnDetail} on ${n.pages} Details with matching plates, no others; ${n.light} accessories without a weight`;
});

check('24 Accessories have no weight, warm-up is one entry without sets', async t => {
  const d = await t.device(); await d.open();
  const warm = 'Snatch day warm-up, ~15 min incl. ramp sets', extras = [['Chest-supported DB row (upper back)', '2×10'], ['Face pull or band pull-apart (posture)', '2×15'], ['Pallof press (core)', '2×10/side']];
  const audit = async (where, rows, boxes) => {
    const text = await d.main.innerText();
    same(`${where} rows`, rowsIn(text).map(r => r[0]), [...WEEK4A.map(s => s.split(/ \d+×/)[0]), ...rows.map(r => r[0])]);
    same(`${where} accessories`, rowsIn(text).slice(4), rows);
    ok(textLines(text).some(l => l === warm || /warm-up/i.test(l)), `${where}: short warm-up line missing`); // collapsible summary may replace the paragraph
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
    await d.week(n); await eq(`week ${n}`, async () => (await d.main.innerText()).match(/\d of 3 done/)?.[0], n < 4 ? '3 of 3 done' : '0 of 3 done');
    const text = await d.main.innerText();
    same(`week ${n} sessions marked completed`, textLines(text).filter(l => /^Completed(?:\s|$)/.test(l)).length, n < 4 ? 3 : 0);
    ok(!/Completed (Nov|Dec) \d+/.test(text), `week ${n} still shows Nov/Dec completed dates`);
  }
  await d.week(3); return `picker ${(await picker()).slice(0, 5).join(', ')}; week 3 ${textLines(await d.main.innerText()).filter(l => /^Completed(?:\s|$)/.test(l)).join(', ')}`;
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
  const deadliftRows = TARGETS.filter(r => liftOf(r[2]) === 'deadlift');
  same('snatch change leaves deadlift rows', withMaxes(up).filter(r => liftOf(r[2]) === 'deadlift').map(r => r[6]), deadliftRows.map(r => r[6]));
  await saveMaxes(d, { Snatch: 195 });
  await all('140 lb/135 lb/170 lb/220 lb'); await planMatches(d, up, true);
  await d.page.reload(); await all('140 lb/135 lb/170 lb/220 lb'); await planMatches(d, up);

  await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap();
  await d.button(/^Reset to 185/).tap(); await all('135 lb/125 lb/160 lb/220 lb'); await planMatches(d);

  await d.pick(4, 'D');
  await eq('deadlift at 400', () => d.lift('Conventional deadlift from floor'), 'Conventional deadlift from floor 3×5 @ 70% · 280 lb RPE 6.5');
  const heavier = { ...MAXES, deadlift: 420 };
  await saveMaxes(d, { 'Conventional Deadlift': 420 });
  await d.tab('Today'); await eq('deadlift at 420', () => d.lift('Conventional deadlift from floor'), `Conventional deadlift from floor 3×5 @ 70% · ${nearest5(70, 420)} lb RPE 6.5`);
  await planMatches(d, heavier);
  await saveMaxes(d, { Snatch: 195, 'Conventional Deadlift': 420 });
  await d.tab('Today'); await eq('snatch change keeps deadlift', () => d.lift('Conventional deadlift from floor'), `Conventional deadlift from floor 3×5 @ 70% · ${nearest5(70, 420)} lb RPE 6.5`);
  await planMatches(d, { ...heavier, snatch: 195 });

  await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap();
  await d.button(/^Reset to 185/).tap(); await d.pick(4, 'A'); await all('135 lb/125 lb/160 lb/220 lb'); await planMatches(d);

  const other = { snatch: 180, cj: 242, back: 315, front: 261, deadlift: 410 }; // every field drives its own lift
  await saveMaxes(d, { Snatch: 180, 'Clean & Jerk': 242, 'Back Squat': 315, 'Front Squat': 261, 'Conventional Deadlift': 410 }); await planMatches(d, other);
  return `Snatch 195 moved ${moved} of ${TARGETS.filter(r => liftOf(r[2]) === 'snatch').length} snatch rows and no other; deadlift 420 moved Day D to ${nearest5(70, 420)} lb; kept after reload; reset gives 135`;
});

check('27 Blank and absurd maxes are refused and change nothing', async t => {
  const d = await t.device(); await d.open(); const refused = [];
  await saveMaxes(d, { Snatch: 190 }); await d.ctx.clock.fastForward(10_000);
  const before = JSON.stringify(await d.stored());
  for (const [label, v] of [['Snatch', ''], ['Snatch', '0'], ['Clean & Jerk', '-230'], ['Back Squat', '44'], ['Front Squat', '1501'], ['Conventional Deadlift', '0'], ['Conventional Deadlift', '1501'], ['Snatch', '999999'], ['Snatch', '1e9']]) {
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
  const doneRow = d.main.getByRole('link', { name: `${HERO} done` }), weekDone = async n => { await d.openPlan(); await d.week(n); const s = (await d.main.innerText()).match(/\d of 3 done/)[0]; await d.tab('Today'); return s; };
  await d.set('Snatch from floor', 1).tap(); await d.status('Completed');
  await eq('hero', d.title, 'Week 4 Day B'); await doneRow.waitFor(); await d.page.reload(); await eq('hero after reload', d.title, 'Week 4 Day B'); await doneRow.waitFor();
  same('week 4', await weekDone(4), '1 of 3 done');

  await d.status('Completed'); await eq('hero', d.title, 'Week 4 Day C');
  await d.button('Undo').tap(); await eq('hero after Undo', d.title, 'Week 4 Day B');
  ok(!await d.main.getByRole('link', { name: 'Week 4 Day B done' }).count(), 'Undo left the done row');
  await d.page.reload(); await eq('hero after Undo and reload', d.title, 'Week 4 Day B'); same('week 4 after Undo', await weekDone(4), '1 of 3 done');

  await finish3(d, ['Week 4 Day B', 'Week 4 Day C']); await eq('after all three', d.title, 'Week 5 Day A');
  same('week 4 finished', await weekDone(4), '3 of 3 done'); await d.page.reload(); await eq('reopened', d.title, 'Week 5 Day A');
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
  await create('Saturday Pulls', '2026-12-26', [{ name: 'Clean Pull', Sets: 3, Reps: '2', Load: 100 }, { name: 'Good Morning', Sets: 3, Reps: '8', Load: 40, unit: 'kg' }, { name: 'Plank', Sets: 2, Reps: '40s', Load: '' }]);
  await create('Friday Technique', '2026-12-18', [{ name: 'Power Snatch', Sets: 4, Reps: '2', Load: 70, zone: 'Blue' }]);
  await d.tab('Log'); await d.button('Training note').tap(); await d.main.getByRole('textbox', { name: 'Training note' }).fill('Hips quick today'); await d.button('Save note').tap();
  await d.open('#/settings'); for (const [k, v] of [['Calories in', 2450], ['Calories out', 2950], ['Active min', 75]]) await d.main.getByLabel(k).fill(String(v));
  const live = await t.device({ time: at('2026-12-23T09:30:00') }); await live.open(); await live.set('Snatch', 1).tap(); await live.status('Live');
  const out = { used: await d.stored(), live: await live.stored() };
  ok(out.used.v === 1 && out.used.workouts.length === 13 && out.live.workouts.some(w => w.status === 'live'), 'that is not the version 1 app');
  await writeFile(V1_FILE, `{\n${Object.entries(out).map(([k, s]) => `"${k}": {"v": 1, "todayId": ${JSON.stringify(s.todayId)}, "goals": ${JSON.stringify(s.goals)},\n "workouts": [\n  ${s.workouts.map(w => JSON.stringify(w)).join(',\n  ')}],\n "entries": [${s.entries.map(e => JSON.stringify(e)).join(',\n  ')}]}`).join(',\n')}\n}\n`);
  return `${out.used.workouts.length} workouts, ${out.used.entries.length} entries, and a live session`;
});

const KEPT = ['Friday Technique', 'Saturday Pulls', 'Snatch + Clean & Jerk — Meso 2 Wk 2', V1_HERO, 'Squat + Press — Meso 2 Wk 4 Deload'];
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
  same('log entries', now.entries, old.entries); same('goals', now.goals, old.goals);
  await d.tab('Today'); await eq('hero', d.title, HERO); await eq('its lifts', () => heroLifts(d), WEEK4A);
  const open = async title => { await d.tab('Workouts'); await d.main.getByRole('link', { name: title }).tap(); await eq('opened', d.h1, title); };
  await open('Saturday Pulls'); same('custom weights', rowsIn(await d.main.innerText()), [['Clean Pull', '3×2 @ 100% · 230 lb'], ['Good Morning', '3×8 · 40 kg'], ['Plank', '2×40s']]);
  await open('Friday Technique'); same('custom weights', rowsIn(await d.main.innerText()), [['Power Snatch', '4×2 @ 70% · 130 lb']]);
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

  const l = await t.device({ state: live }); await l.ctx.clock.pauseAt(WED_10AM + 1000); await l.open();
  const since = live.workouts.find(w => w.status === 'live').startedAt, reads = later => { const n = Math.floor((WED_10AM + 1000 + later - since) / 1000); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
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
  await planMatches(b, { ...MAXES, snatch: 195, front: 270, deadlift: 400 });
  await b.week(4); await eq('week 4', async () => (await b.main.innerText()).match(/\d of 3 done/)[0], '2 of 3 done');
  return 'maxes 195 and 270, two sessions done, Week 6 Day C picked and one set ticked, all there';
});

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
  await d.hero.getByRole('link', { name: HERO }).tap(); await d.main.getByText(cue, { exact: true }).waitFor();
  await d.button('Reset to the plan').tap(); await eq('reset', () => d.lift(first), WEEK4A[0]); await eq('reset sets', d.done, `0 of ${SETS} done`);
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

check('33 Nothing personal in docs/ and scripts/', async () => {
  const words = [['body', 'weight'], ['wai', 'st'], ['fat', ' loss'], ['review', ':'], ['\\bT', 'y\\b']].map(w => new RegExp(w.join(''), w[0].startsWith('\\b') ? '' : 'i')); // split, or this line would match itself
  const extra = [
    ['Free', 'style'], ['Spr', 'int'], ['cardio', ' class'],
    ['[A-Z0-9._%+-]+', '@', '[A-Z0-9.-]+\\.[A-Z]{2,}'],
  ].map(w => new RegExp(w.join(''), 'i'));
  const weekdays = [['Satur', 'day'], ['Sun', 'day'], ['Mon', 'day'], ['Tues', 'day'], ['Wednes', 'day'], ['Thurs', 'day'], ['Fri', 'day']]
    .map(w => new RegExp(`\\b${w.join('')}\\b`)); // capitalized names only, so monday/sunday week-bound variables are not hits
  const files = async dir => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(e => (e.isDirectory() ? files(path.join(dir, e.name)) : path.join(dir, e.name))))).flat();
  const all = [...await files(APP), ...await files(path.join(ROOT, 'scripts'))], hits = [];
  for (const f of all) {
    const rel = path.relative(ROOT, f);
    (await readFile(f, 'latin1')).split('\n').forEach((line, i) => {
      if (rel === 'scripts/make-plan.py' && (/PRIVATE|CUTS|re\.compile/.test(line) || /^\s*r["']/.test(line))) return; // the sanitizer must name the stripped terms
      for (const w of words) if (w.test(line)) hits.push(`${rel}:${i + 1} ${line.match(w)[0]}`);
    });
  }
  const changed = (() => {
    try {
      const listed = `${execFileSync('git', ['diff', '--name-only', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })}${execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })}`;
      return [...new Set(listed.split('\n').filter(Boolean))].map(f => path.join(ROOT, f));
    } catch { return []; }
  })();
  for (const f of changed) {
    const rel = path.relative(ROOT, f);
    if (rel === 'scripts/verify.mjs' || rel === 'scripts/make-plan.py' || rel.startsWith('verification/') || /\.(png|jpe?g|webp|gif)$/i.test(rel)) continue; // fixtures, the sanitizer and generated screenshots
    let body;
    try { body = await readFile(f, 'latin1'); } catch { continue; }
    body.split('\n').forEach((line, i) => {
      const scrubbed = /\.css$/i.test(f) ? line.replace(/class(Name)?\s*=\s*["'][^"']*["']/g, '').replace(/\.[A-Za-z_-][\w-]*/g, '') : line;
      for (const w of [...extra, ...weekdays]) if (w.test(scrubbed) && !/^classic$/i.test(scrubbed.match(w)[0])) hits.push(`${rel}:${i + 1} ${scrubbed.match(w)[0]}`);
    });
  }
  ok(all.length > 8 && !hits.length, hits.join(', ') || 'found no files');
  return `${all.length} files, ${changed.length} modified or added`;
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
    await eq('new worker', () => worker(d), { controller: 'activated', waiting: false, caches: ['barbell-cache-v3'] }, 15_000);
    t.server.slow = {}; await d.page.reload(); await eq('new app', d.title, HERO); await eq('its lifts', () => heroLifts(d), WEEK4A);
    await d.tab('Workouts'); await d.main.getByRole('link', { name: V1_HERO }).waitFor(); ok(!d.problems.length, d.problems.join(' | '));
    last = d;
  }
  await t.server.stop();
  await last.page.reload(); await last.tab('Today'); await eq('offline', last.title, HERO); await eq('offline lifts', () => heroLifts(last), WEEK4A);
  await last.openPlan(); await last.week(14);
  const dayB = await last.region('Week 14 Day B').innerText();
  await eq('offline test week', async () => rowsIn(dayB).filter(r => /[@%]|\b(lb|kg)\b/.test(r[1])).length, 4);
  ok(!/Front squat/i.test(dayB), 'Week 14 Day B still lists front squat work');
  const other = last.problems.filter(p => !/^request failed|^console: (Failed to load resource|.*(Could not connect|network))/i.test(p)); ok(!other.length, other.join(' | '));
  last.problems.length = 0;
  return `${seen.join('; ')}; then offline`;
});

if (OUT) check('21 Screenshots', async t => {
  const files = [], shot = async (d, name) => { files.push(name); await d.page.screenshot({ path: path.join(OUT, name), animations: 'disabled' }); };
  const settle = async d => { await d.ctx.clock.fastForward(7000); await d.page.locator('#toast').waitFor({ state: 'hidden' }); };
  const full = async (d, name) => { // a screen as tall as the page, so the fixed tab bar covers nothing
    await d.page.setViewportSize({ width: 390, height: await d.page.evaluate(() => document.documentElement.scrollHeight) }); await shot(d, name); await d.page.setViewportSize({ width: 390, height: 844 });
  };
  const top = d => d.page.evaluate(() => window.scrollTo(0, 0));
  for (const colorScheme of ['light', 'dark']) {
    const d = await t.device({ colorScheme }); await d.open();
    await d.quick('Meal', 'Chicken & rice bowl', 650); await d.quick('Meal', 'Eggs & oats', 480); await d.quick('Burn', 'Walk', 130, 30);
    for (const n of [1, 2]) await d.set('Snatch from floor', n).tap();
    await settle(d); await top(d); await shot(d, `today-${colorScheme}.png`);
    if (colorScheme === 'dark') continue;
    await full(d, 'today-light-full.png');
    await d.openPlan(); await d.week(4); await full(d, 'plan-week-4.png');
    await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await shot(d, 'workouts.png');
    await d.tab('Log'); await d.button('Training note').tap(); await d.button('Jerk lockout solid').tap(); await d.button('Meal', d.main).tap(); await settle(d); await top(d); await shot(d, 'log.png');
    await d.tab('Today'); await d.main.getByRole('link', { name: 'Settings and backup' }).tap(); await d.button('Save maxes').waitFor(); await shot(d, 'maxes.png');
    await d.tab('Today'); await d.hero.getByRole('link', { name: HERO }).tap(); await eq('Detail', d.h1, HERO); await shot(d, 'workout-detail.png');
    for (const [z, m] of [['Gray', 10], ['Blue', 20], ['Green', 30], ['Yellow', 25], ['Red', 5]]) await d.main.getByLabel(`${z} zone minutes`).fill(String(m));
    for (const [k, v] of [['MEPs', '260'], ['Avg HR', '131'], ['Peak HR', '176'], ['Session notes', 'Snatch bar path good. Jerk lockout solid.']]) await d.main.getByLabel(k).fill(v);
    await d.main.getByLabel('Session notes').blur();
    await d.main.getByLabel('MEPs').evaluate(e => e.closest('section').scrollIntoView({ block: 'start' })); await shot(d, 'workout-effort.png');
  }
  return `saved ${files.length} files to verification/`;
});

check('38 Day C is core and Day D is optional', async t => {
  const d = await t.device(); await d.open(); await d.openPlan(); await d.week(4);
  const card = async (week, day) => d.region(`Week ${week} Day ${day}`).innerText();
  ok(!/\bOptional\b/.test(await card(4, 'C')), 'Week 4 Day C is marked Optional');
  ok(/\bOptional\b/.test(await card(4, 'D')), 'Week 4 Day D is missing the Optional badge');
  for (const week of [13, 14]) {
    await d.week(week);
    ok(!await d.region(`Week ${week} Day D`).count(), `Week ${week} still has Day D`);
    ok(!/\bOptional\b/.test(await card(week, 'C')), `Week ${week} Day C is marked Optional`);
  }
  await d.week(4);
  await d.region('Week 4 Day D').getByRole('link').tap(); await eq('Day D opens', d.h1, 'Week 4 Day D');
  await d.button("Set as today's workout").tap(); await eq('Day D is today', d.title, 'Week 4 Day D');
  await d.status('Live'); await d.set('Conventional deadlift from floor', 1).tap();
  await eq('Day D set logged', d.done, '1 of 10 done');
  await d.status('Completed');
  await d.tab('Today'); await eq('core rotation skips Day D', d.title, HERO);
  await finish3(d, ['Week 4 Day A', 'Week 4 Day B', 'Week 4 Day C']);
  await eq('after core week', d.title, 'Week 5 Day A');
  return 'Week 4 Day C core, Day D Optional and loggable; Weeks 13–14 have no Day D; A/B/C still advance to Week 5 Day A';
});

check('39 Weeks 5 and 10 are active deloads', async t => {
  const d = await t.device(); await d.open();
  for (const week of [5, 10]) {
    const core = TARGETS.filter(r => r[0] === week && r[1] !== 'D');
    ok(core.length && core.every(r => r[5] >= 70 && r[5] <= 78), `Week ${week} core percentages are not 70–78%: ${core.map(r => r[5])}`);
    await d.openPlan(); await d.week(week);
    const text = await d.region(`Week ${week} Day C`).innerText();
    ok(/Romanian deadlift \(hamstrings\)/.test(text) && /2×8/.test(text), `Week ${week} Day C RDL is not 2×8: ${text}`);
    await d.region(`Week ${week} Day C`).getByRole('link').tap(); await eq('Detail', d.h1, `Week ${week} Day C`);
    const detail = await d.main.innerText();
    ok(/Romanian deadlift \(hamstrings\)/.test(detail) && /2×8/.test(detail) && /RPE 5\.5/.test(detail), `Week ${week} Day C Detail RDL is not 2×8 @ RPE 5.5`);
    ok(!/\d+\s*lb/.test(rowsIn(detail).find(r => /Romanian deadlift/.test(r[0]))?.[1] || ''), 'RDL showed a percentage-max weight');
  }
  return 'W5 and W10 core loads stay 70–78%; Day C RDL is 2×8 @ RPE 5.5 with no max weight';
});

check('40 Week 14 tests are unstacked', async t => {
  const d = await t.device(); await d.open(); await d.openPlan(); await d.week(14);
  const day = async n => d.region(`Week 14 Day ${n}`).innerText();
  const a = await day('A'), b = await day('B'), c = await day('C');
  ok(/TEST: Snatch/.test(a) && !/Clean & jerk/.test(a) && !/Back squat/.test(a), `Day A is not snatch-only: ${a}`);
  ok(/TEST: Clean & jerk/.test(b) && !/Snatch/.test(b) && !/Front squat/.test(b) && !/Back squat/.test(b), `Day B is not C&J-only: ${b}`);
  ok(/TEST: Back squat/.test(c) && /Front squat, crisp technique \(optional\)/.test(c) && /2×2 @ 78% · 200 lb/.test(c), `Day C is missing the squat test or optional front squat: ${c}`);
  for (const n of ['A', 'B', 'C']) {
    await d.region(`Week 14 Day ${n}`).getByRole('link').tap(); await eq('Detail', d.h1, `Week 14 Day ${n}`);
    ok(/48\+\s*h/.test(await d.main.innerText()), `Week 14 Day ${n} is missing the 48+ h spacing note`);
    await d.page.goBack(); await eq('back on week 14', d.h1, 'Week 14');
  }
  return 'Day A snatch 1RM, Day B C&J 1RM, Day C back squat 1RM plus optional front squat 2×2 @ 78%; 48+ h note on each day';
});

check('41 Warm-up panel shows primer and PAPE ladders', async t => {
  const d = await t.device(); await d.open();
  await d.hero.getByRole('link', { name: HERO }).tap(); await eq('Detail', d.h1, HERO);
  const toggle = d.main.locator('summary, button, [role=button]').filter({ hasText: /Warm-up/i }).first();
  await toggle.waitFor(); await toggle.tap();
  const panel = d.main.getByRole('region', { name: 'Warm-up' });
  await panel.waitFor();
  const text = await panel.innerText();
  for (const want of ['Tendon/joint primer', 'Working <75%', 'Working 75–84%', 'Working ≥85%', '82–85%', 'Weeks 8–13'])
    ok(text.includes(want), `Warm-up panel is missing ${want}: ${text}`);
  ok(/3[- ]rep|3 reps/.test(text), 'Warm-up panel is missing the Weeks 8–13 3-rep trim tip');
  const names = await d.main.getByRole('checkbox').evaluateAll(els => els.map(e => e.getAttribute('aria-label')));
  ok(!names.some(n => /warm/i.test(n)), `warm-up became a ticked set: ${names}`);
  return 'Week 4 Day A warm-up expands to the tendon primer, PAPE ladders and Weeks 8–13 trim tip';
});

check('42 Readiness, pain and missed reps persist', async t => {
  const d = await t.device(); await d.open();
  await d.hero.getByRole('link', { name: HERO }).tap(); await eq('Detail', d.h1, HERO);
  await d.main.getByLabel('Readiness (1–5)').fill('4');
  await d.main.getByLabel('Pain (0–10)').fill('3');
  await d.main.getByLabel('Missed reps').first().fill('1');
  ok(await d.main.locator('#pain-caution, .caution').filter({ visible: true }).count() === 0, 'pain 3 already showed a caution');
  await d.main.getByLabel('Pain (0–10)').fill('4');
  const caution = d.main.getByText(/informational only/i);
  await caution.waitFor();
  const note = await caution.innerText();
  ok(!/diagnos/i.test(note), `pain caution reads as a diagnosis: ${note}`);
  await d.page.reload();
  await eq('readiness kept', () => d.main.getByLabel('Readiness (1–5)').inputValue(), '4');
  await eq('pain kept', () => d.main.getByLabel('Pain (0–10)').inputValue(), '4');
  await eq('missed reps kept', () => d.main.getByLabel('Missed reps').first().inputValue(), '1');
  await d.main.getByText(/informational only/i).waitFor();
  return 'readiness 4, pain 4 and 1 missed rep kept after reload; pain 4 showed an informational caution';
});

check('43 A four-max backup gains the 400 lb deadlift and keeps logs', async t => {
  const { used } = JSON.parse(await readFile(V1_FILE, 'utf8'));
  const v1 = await t.device({ state: used }); await v1.open();
  same('v1 deadlift default', (await v1.stored()).maxes.deadlift, 400);
  same('v1 meals kept', (await v1.stored()).entries.map(e => e.text), used.entries.map(e => e.text));

  const old = {
    v: 2, todayId: 'custom-keep', goals: { in: 2400, out: 2800, min: 55 },
    maxes: { snatch: 190, cj: 230, back: 305, front: 255 },
    workouts: [{ id: 'custom-keep', title: 'Kept custom session', date: '2026-12-23', status: 'scheduled', notes: 'keep me',
      lifts: [{ name: 'Clean Pull', sets: 3, reps: '2', load: 100, unit: 'cj', done: [false, false, false] }] }],
    entries: [{ id: 'meal-keep', type: 'meal', text: 'Kept oats', ts: WED_10AM, day: '2026-12-23', kcal: 510, min: 0 }],
  };
  const d = await t.device({ state: old }); await d.open();
  const now = await d.stored();
  same('migrated maxes', now.maxes, { snatch: 190, cj: 230, back: 305, front: 255, deadlift: 400 });
  ok(now.workouts.some(w => w.id === 'custom-keep' && w.title === 'Kept custom session' && w.notes === 'keep me'), 'custom workout was dropped');
  same('meal kept', now.entries.map(e => [e.text, e.kcal]), [['Kept oats', 510]]);
  await d.tab('Workouts'); await d.main.getByRole('link', { name: 'Kept custom session' }).waitFor();
  await d.tab('Today'); await eq('Home meal', async () => (await d.home()).in, 510);
  await d.open('#/settings');
  await eq('deadlift field', () => d.main.getByLabel(/Conventional Deadlift/).inputValue(), '400');
  await eq('snatch kept', () => d.main.getByLabel(/^Snatch/).inputValue(), '190');
  return 'v1 and v2 four-max phones keep logs and custom work; missing deadlift becomes 400';
});

check('44 No sideways scroll at 390×844 in light and dark', async t => {
  const problems = [];
  for (const colorScheme of ['light', 'dark']) {
    const d = await t.device({ width: 390, colorScheme }); await d.open();
    const measure = async where => {
      const r = await d.page.evaluate(() => {
        window.scrollTo(500, window.scrollY); const slid = window.scrollX; window.scrollTo(0, window.scrollY);
        return { wide: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth), slid };
      });
      if (r.wide > 390 || r.slid) problems.push(`${where} ${colorScheme}: content ${r.wide} px wide, slides ${r.slid}`);
    };
    await measure('Today');
    await d.hero.getByRole('link', { name: HERO }).tap(); await d.main.getByLabel('Readiness (1–5)').waitFor();
    const warm = d.main.locator('summary, button').filter({ hasText: /warm-up/i }).first();
    if (await warm.count()) await warm.tap();
    await measure('Detail');
    await d.openPlan(); await d.week(4); await measure('Plan week 4');
    await d.open('#/settings'); await d.main.getByLabel(/Conventional Deadlift/).waitFor(); await measure('Settings');
  }
  ok(!problems.length, problems.join(' | '));
  return '390×844 light and dark, Today, Detail, Plan week 4 and Settings, no sideways scroll';
});

/* ---------- run ---------- */
const browser = await webkit.launch({ timeout: 30_000 });
const finish = async code => {
  if (OUT) await writeFile(path.join(OUT, 'report.txt'), lines.join('\n') + '\n');
  await Promise.race([browser.close(), sleep(5000)]);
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
