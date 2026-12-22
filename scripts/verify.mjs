// Proves the published app meets the brief, in WebKit at iPhone size, by touch only.
// Run: npm run verify
// VERIFY_DIR=<folder> serves another copy of the app and leaves verification/ untouched.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.resolve(process.env.VERIFY_DIR || path.join(ROOT, 'docs'));
const OUT = process.env.VERIFY_DIR ? null : path.join(ROOT, 'verification');
const KEY = 'barbell-tracker:v1';
const BASE = '/repo/';
const HERO = 'Snatch + Clean & Jerk — Meso 2 Wk 3';
const WED_10AM = new Date('2026-12-16T10:00:00-08:00').getTime(); // fixed, so weekly totals have one right answer
const CHECK_MS = 60_000;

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
  const bad = [];
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const file = path.join(APP, decodeURIComponent(pathname.slice(BASE.length)) || 'index.html');
    try {
      if (!pathname.startsWith(BASE) || !file.startsWith(APP + path.sep)) throw new Error('outside');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file).slice(1)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
    } catch { bad.push(`404 ${pathname}`); res.writeHead(404).end(); }
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  const stop = () => new Promise(r => { server.close(r); server.closeAllConnections(); });
  return { url: `http://127.0.0.1:${server.address().port}${BASE}`, bad, stop };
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

async function device(browser, server, { width = 390, colorScheme = 'light', init, initArg, realClock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    colorScheme, locale: 'en-US', timezoneId: 'America/Los_Angeles' });
  ctx.setDefaultTimeout(8000);
  if (!realClock) await ctx.clock.install({ time: WED_10AM });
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
    /** "Snatch 5×2 @ 82% Yellow" for a lift shown on screen. */
    async lift(name) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = (await main.innerText()).match(new RegExp(`^${esc}\\s+(\\d+×.+)\\s+(Gray|Blue|Green|Yellow|Red) zone`, 'm'));
      return m && `${name} ${m[1].trim()} ${m[2]}`;
    },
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

check('1 Today hero shows the planned session', async t => {
  const d = await t.device(); await d.open();
  const title = await eq('title', d.title, HERO);
  const lifts = [];
  for (const [name, rx] of [['Snatch', '5×2 @ 82%'], ['Clean & Jerk', '4×1+1 @ 85%'], ['Front Squat', '3×3 @ 80%']]) {
    const got = await d.lift(name);
    ok(got?.startsWith(`${name} ${rx} `), `${name}: expected "${rx}" and a zone, saw ${got}`);
    lifts.push(got);
  }
  return `${title}; ${lifts.join('; ')}`;
});

check('2 Sets tick, move the bar, survive reload, untick', async t => {
  const d = await t.device(); await d.open();
  const bar = d.page.getByRole('progressbar', { name: 'Sets completed' });
  const shot = () => bar.screenshot({ animations: 'disabled' });
  const value = () => bar.getAttribute('aria-valuenow');
  await eq('start', d.done, '0 of 12 done'); // 5 + 4 + 3
  const empty = await shot();
  await d.set('Snatch', 1).tap(); await eq('one set', d.done, '1 of 12 done');
  const one = await shot();
  await d.set('Front Squat', 3).tap(); await eq('two sets', d.done, '2 of 12 done'); await eq('bar value', value, '2');
  const two = await shot();
  ok(!empty.equals(one) && !one.equals(two), 'the bar looks the same after ticking a set');
  await d.page.reload();
  await eq('after reload', d.done, '2 of 12 done');
  ok((await shot()).equals(two), 'the bar looks different after reload');
  ok(await d.set('Snatch', 1).isChecked() && await d.set('Front Squat', 3).isChecked() && !await d.set('Snatch', 2).isChecked(), 'the wrong sets are ticked after reload');
  await d.set('Snatch', 1).tap(); await d.set('Front Squat', 3).tap();
  await eq('unticked', d.done, '0 of 12 done'); await eq('bar value', value, '0');
  await d.page.mouse.move(0, 0);
  ok((await shot()).equals(empty), 'the bar did not return to empty');
  await d.page.reload(); await eq('unticked after reload', d.done, '0 of 12 done');
  return '0 > 1 > 2 of 12, reload 2 of 12, untick 0 of 12, bar redraws each time';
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
  await d.ctx.clock.fastForward('10:00'); const end = await eq('10 min after Completed', d.timer, '1:02:15');
  await d.page.reload(); await eq('Completed, after reload', d.timer, '1:02:15');
  ok(await d.button('Completed').getAttribute('aria-pressed') === 'true', 'Completed is not selected after reload');
  return `real clock ${ticked} after 2.6 s; reopened at ${back}; stopped at ${end}`;
});

check("4 Edit today's workout and add a new one", async t => {
  const d = await t.device(); await d.open();
  await d.set('Snatch', 1).tap();
  await d.button('Edit', d.hero).tap();
  await d.fillLift(1, { Sets: 6, Load: 84 });
  await d.button('+ Add lift', d.sheet).tap();
  await d.fillLift(4, { name: 'Snatch Pull', Sets: 4, Reps: '3', Load: 95, zone: 'Red' });
  await d.save();
  const edited = async () => [await d.lift('Snatch'), await d.lift('Snatch Pull'), await d.done()];
  const want = ['Snatch 6×2 @ 84% Yellow', 'Snatch Pull 4×3 @ 95% Red', '1 of 17 done'];
  await eq('edited', edited, want); await d.page.reload(); await eq('edited, after reload', edited, want);

  await d.button(/new/i, d.hero).tap();
  await d.sheet.getByLabel('Title').fill('Evening Pulls');
  await d.fillLift(1, { name: 'Clean Pull', Sets: 3, Reps: '2', Load: 100 });
  await d.save(); await d.page.reload();
  const heroNow = await d.title();
  await d.tab('Workouts');
  for (const name of ['Evening Pulls', HERO]) await d.main.getByRole('link', { name }).first().waitFor();
  await d.main.getByRole('link', { name: 'Evening Pulls' }).tap();
  await eq('new workout', () => d.lift('Clean Pull').then(s => s?.replace(/ \w+$/, '')), 'Clean Pull 3×2 @ 100%');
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
  const pastTitle = (await past.innerText()).split('\n').find(s => s.includes('—'));
  await past.tap(); await eq('past workout opens', () => d.main.getByRole('heading', { level: 1 }).innerText(), pastTitle);
  return `all 9 fields kept; bar ${drawn} for 10/20/30/25/5 min`;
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
    const s = await d.main.innerText(), n = label => s.match(new RegExp(`([\\d,/]+)\\s+${label}`))?.[1];
    return { sessions: n('Sessions'), sets: +n('Sets'), minutes: +n('Minutes'), meps: +n('MEPs') };
  };
  const recent = await list('Recent').count(), upcoming = await list('Upcoming').count();
  ok(recent >= 2 && upcoming >= 2, `${recent} recent, ${upcoming} upcoming`);
  // This week is Mon Dec 14 to Sun Dec 20. The one finished session in it supplies the starting totals.
  const thisWeek = d.main.getByRole('link').filter({ hasText: /(?<!\d)(1[4-9]|20)\s*Dec/ });
  const finished = thisWeek.filter({ hasText: /\d+\/\d+/ }), n = await thisWeek.count();
  ok(await finished.count() === 1, 'expected one finished session this week');
  const sets = Number((await finished.innerText()).match(/(\d+)\/\d+/)[1]);
  await finished.tap();
  let minutes = 0; for (const z of ['Gray', 'Blue', 'Green', 'Yellow', 'Red']) minutes += Number(await d.main.getByLabel(`${z} zone minutes`).inputValue());
  const meps = Number(await d.main.getByLabel('MEPs').inputValue());
  await d.tab('Workouts'); await eq('week at start', totals, { sessions: `1/${n}`, sets, minutes, meps });

  await d.tab('Today'); for (const s of [1, 2, 3]) await d.set('Snatch', s).tap();
  await d.status('Live'); await d.ctx.clock.fastForward('45:00'); await d.status('Completed');
  await d.hero.getByRole('link', { name: HERO }).tap(); await d.main.getByLabel('MEPs').fill('100');
  await d.tab('Workouts');
  const week = await eq('week after 3 sets, 45 min, 100 MEPs', totals, { sessions: `2/${n}`, sets: sets + 3, minutes: minutes + 45, meps: meps + 100 });

  await d.button('+ New Workout').tap();
  await d.sheet.getByLabel('Title').fill('Saturday Pulls'); await d.sheet.getByLabel('Date').fill('2026-12-19');
  await d.fillLift(1, { name: 'Clean Pull' }); await d.save(); await d.page.reload();
  await list('Upcoming').filter({ hasText: 'Saturday Pulls' }).waitFor();

  const next = list('Upcoming').first(), title = (await next.innerText()).split('\n').find(s => s.includes('—'));
  await next.tap(); await d.button("Set as today's workout").tap();
  await d.tab('Today'); await eq('hero', d.title, title); await d.page.reload(); await eq('hero after reload', d.title, title);
  return `${recent} recent, ${upcoming} upcoming; week ${JSON.stringify(week)}; hero became "${title}"`;
});

const usedApp = async d => { // leaves something in every part of the state
  await d.open(); await d.set('Snatch', 1).tap(); await d.quick('Meal', 'Eggs "over easy" & toast', 420); await d.quick('Burn', 'Walk', 130, 30);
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
    await b.tab('Today'); await eq('Home', b.home, { in: 420, out: 130, net: 290, min: 30 }); await eq('sets', b.done, '1 of 12 done');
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
  const d = await t.device(); await d.open('#/settings');
  const evil = '"\'><img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
  const poison = v => (typeof v === 'string' ? (/^\d{4}-\d\d-\d\d$|^(meal|burn|note|scheduled|live|completed)$/.test(v) ? v : evil) : Array.isArray(v) ? v.map(poison)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, poison(x)])) : v);
  const day = '2026-12-16', ts = WED_10AM;
  const state = { v: 1, todayId: 'w1', goals: { in: evil, out: evil, min: evil },
    workouts: [{ id: 'w1', title: 'a', date: day, duration: 60, notes: 'a', status: 'scheduled', meps: evil, avgHr: evil, zones: { gray: evil, red: 5 }, lifts: [{ name: 'a', sets: 3, reps: 'a', load: evil, unit: 'a', zone: 'a', done: [] }] },
      { id: 'w2', title: 'a', date: evil, status: evil, lifts: [{ name: 'a', sets: 3, reps: 'a' }] }],
    entries: ['meal', 'burn', 'note'].map((type, i) => ({ id: `e${i}`, type, text: 'a', ts, day, kcal: 100, min: 5 })) };
  const hostile = poison(state);
  hostile.todayId = hostile.workouts[0].id; hostile.workouts[1].id = `2${evil}`;
  hostile.entries.forEach((e, i) => { e.id = `${i}${evil}`; });
  await d.importFile('hostile.json', JSON.stringify(hostile));
  const inert = async where => {
    const hit = await d.page.evaluate(() => ({ pwned: window.pwned, tags: document.querySelectorAll('img,main script,dialog script,[onerror]').length }));
    ok(!hit.pwned && !hit.tags, `${where}: markup came alive ${JSON.stringify(hit)}`);
  };
  await d.hero.getByRole('heading', { level: 2 }).filter({ hasText: '<img src=x' }).waitFor(); await inert('Today');
  await d.button('Edit', d.hero).tap(); await d.sheet.waitFor(); await inert('editor'); await d.button('Cancel', d.sheet).tap();
  await d.hero.getByRole('link').first().tap(); await d.main.getByLabel('Session notes').waitFor(); await inert('Detail');
  await d.tab('Workouts'); await d.main.getByRole('link').first().waitFor(); await inert('Workouts');
  await d.tab('Log'); await eq('log rows', () => d.main.getByRole('button', { name: /^Delete / }).count(), 3); await inert('Log');
  await d.main.getByRole('button').filter({ hasText: '<img src=x' }).first().tap(); await d.sheet.waitFor(); await inert('entry sheet'); await d.button('Cancel', d.sheet).tap();
  await d.main.getByRole('button', { name: /^Delete / }).first().tap(); await inert('toast');
  await d.open('#/settings'); await inert('Settings');
  return 'imported, shown literally on Today, editor, Detail, Workouts, Log, entry sheet, toast, Settings; 0 injected elements';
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
  for (const [f, re] of [['index.html', /(?:src|href)\s*=\s*["']\/[^"']*/g], ['styles.css', /url\(\s*["']?\/[^)]*/g], ['app.js', /["'`]\/[\w./-]+\.\w+["'`]/g], ['sw.js', /["'`]\/[^"'`]*["'`]/g], ['manifest.json', /"(?:src|start_url|scope|id)"\s*:\s*"\/[^"]*/g]])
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
    await d.set('Snatch', 1).tap(); await d.status('Live'); await d.ctx.clock.fastForward('01:12:33');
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
    await d.button('Edit', d.hero).tap(); await d.sheet.waitFor(); await measure('editor sheet'); await d.button('Cancel', d.sheet).tap();
    await d.button('+ Burn').tap(); await d.sheet.waitFor(); await measure('burn sheet'); await d.button('Cancel', d.sheet).tap();
    await d.hero.getByRole('link', { name: HERO }).tap(); await d.main.getByLabel('Session notes').waitFor();
    for (const z of ['Gray', 'Blue', 'Green', 'Yellow', 'Red']) await d.main.getByLabel(`${z} zone minutes`).fill('120');
    await measure('Detail');
    await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await measure('Workouts');
    await d.tab('Log'); await d.button('Log meal').waitFor(); await measure('Log meal');
    await d.button('Training note').tap(); await measure('Log note');
    await d.open('#/settings'); await d.button(/^Export/).waitFor(); await measure('Settings');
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
  const heading = await d.main.locator('h2:has(+ section)', { hasText: 'Dec 16' }).innerText();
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
  await d.set('Snatch', 1).tap();
  await t.server.stop();
  ok(await fetch(t.server.url).then(() => false, () => true), 'the server still answers, so this would prove nothing');
  await d.page.reload(); await eq('offline title', d.title, HERO); await eq('offline sets', d.done, '1 of 12 done');
  const styled = await d.button('Edit', d.hero).evaluate(e => getComputedStyle(e).borderRadius); ok(styled !== '0px', 'opened offline without its styles');
  await d.set('Snatch', 2).tap(); await d.page.reload(); await eq('offline change kept', d.done, '2 of 12 done');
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
  await d.tab('Workouts'); await d.main.getByRole('link', { name: /Back Squat \+ Jerk/ }).tap();
  await d.button("Set as today's workout").tap(); await d.ctx.clock.fastForward('10:00');
  await d.tab('Workouts'); await d.main.getByRole('link', { name: HERO }).tap();
  return `first session reads ${await eq('paused timer', d.timer, '00:05')} ten minutes later`;
});

if (OUT) check('21 Screenshots', async t => {
  const shot = (d, name, opts) => d.page.screenshot({ path: path.join(OUT, name), animations: 'disabled', ...opts });
  const settle = async d => { await d.ctx.clock.fastForward(7000); await d.page.getByRole('status').filter({ visible: true }).waitFor({ state: 'hidden' }); };
  for (const colorScheme of ['light', 'dark']) {
    const d = await t.device({ colorScheme }); await d.open();
    await d.quick('Meal', 'Chicken & rice bowl', 650); await d.quick('Meal', 'Eggs & oats', 480); await d.quick('Burn', 'Walk', 130, 30);
    for (const n of [1, 2, 3, 4, 5]) await d.set('Snatch', n).tap(); await d.set('Clean & Jerk', 1).tap();
    await d.status('Live'); await d.ctx.clock.fastForward('42:10'); await settle(d);
    await d.page.evaluate(() => window.scrollTo(0, 0)); await shot(d, `today-${colorScheme}.png`);
    if (colorScheme === 'dark') continue;
    await shot(d, 'today-light-full.png', { fullPage: true });
    await d.tab('Workouts'); await d.button('+ New Workout').waitFor(); await shot(d, 'workouts.png');
    await d.tab('Log'); await d.button('Training note').tap(); await d.button('Jerk lockout solid').tap(); await d.button('Meal', d.main).tap(); await settle(d);
    await d.page.evaluate(() => window.scrollTo(0, 0)); await shot(d, 'log.png');
    await d.tab('Today'); await d.hero.getByRole('link', { name: HERO }).tap();
    for (const [z, m] of [['Gray', 10], ['Blue', 20], ['Green', 30], ['Yellow', 25], ['Red', 5]]) await d.main.getByLabel(`${z} zone minutes`).fill(String(m));
    for (const [k, v] of [['MEPs', '260'], ['Avg HR', '131'], ['Peak HR', '176'], ['Session notes', 'Snatch bar path good. Jerk lockout solid.']]) await d.main.getByLabel(k).fill(v);
    await d.main.getByLabel('Session notes').blur();
    await d.main.getByLabel('MEPs').evaluate(e => e.closest('section').scrollIntoView({ block: 'start' })); await shot(d, 'workout-detail.png');
  }
  return 'saved 6 files to verification/';
});

/* ---------- run ---------- */
const browser = await webkit.launch({ timeout: 30_000 });
const finish = async code => {
  if (OUT) await writeFile(path.join(OUT, 'report.txt'), lines.join('\n') + '\n');
  await Promise.race([browser.close(), sleep(5000)]);
  process.exit(code);
};
setTimeout(() => { say('FAIL  watchdog: the run took over 8 minutes'); finish(2); }, 480_000).unref();
if (OUT) await mkdir(OUT, { recursive: true });

const digest = createHash('sha256');
for (const f of ['index.html', 'app.js', 'styles.css', 'sw.js', 'manifest.json']) digest.update(await readFile(path.join(APP, f)));
say(`Barbell verify, WebKit ${browser.version()}, ${new Date().toISOString()}, app sha256 ${digest.digest('hex').slice(0, 12)}${OUT ? '' : `, serving ${APP}`}`);

const tally = { PASS: 0, FAIL: 0, SKIP: 0 };
for (const { name, fn } of checks) {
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
