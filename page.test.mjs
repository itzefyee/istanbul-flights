// Opens the real page in headless Chrome, at phone and desktop size, and forces every state it can be in.
// Run with: node --test page.test.mjs   (needs Node.js 22 or newer and Chrome, or CHROME=<path>)
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { dealLabel, day, isNonstop, nightsBetween, perDay, routeUrl, searchUrl, validateConfig, visibleConfig } from './fares.mjs';

const BASE = '/istanbul-flights/'; // GitHub Pages serves the site from this folder
const SIZES = { phone: [390, 844], desktop: [1280, 900] };
const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.json': 'application/json', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const file = p => readFileSync(new URL(p, import.meta.url));
const json = p => JSON.parse(file(p));
const cfg = visibleConfig(validateConfig(json('destinations.json')));
const ids = cfg.destinations.map(d => d.id);
const saved = Object.fromEntries(ids.map(id => [id, json(`data/${id}.json`)]));
const checked = Math.max(...Object.values(saved).map(d => Date.parse(d.checkedAt)));

/* a server like GitHub Pages: a missing file gets 404.html. fake maps a path to { status, body }, 'hang' or 'late'. */
let fake = {}, server, origin, chrome, profile, ws, seq = 0;
const waiting = new Map(), listeners = new Set();
const answer = (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const name = path === BASE ? 'index.html' : path.startsWith(BASE) ? path.slice(BASE.length) : null;
  const f = fake[name];
  if (f === 'hang') return;
  const send = (status, type, body) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  if (f && f !== 'late') return send(f.status ?? 200, TYPES[extname(name)], typeof f.body === 'string' ? f.body : JSON.stringify(f.body ?? ''));
  if (f === 'late') { fake[name] = null; return setTimeout(answer, 600, req, res); }
  try { send(200, TYPES[extname(name)] ?? 'text/plain', file(name)); } catch { send(404, 'text/html', file('404.html')); }
};

const cdp = (method, params = {}, sessionId) => new Promise((ok, no) => { waiting.set(++seq, { ok, no, method }); ws.send(JSON.stringify({ id: seq, method, params, sessionId })); });

before(async () => {
  server = http.createServer(answer);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
  const bin = process.env.CHROME || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
  assert.ok(bin, 'Chrome was not found, set CHROME to its path');
  profile = mkdtempSync(join(tmpdir(), 'fares-'));
  // GitHub's Linux runners do not always allow the Chrome sandbox. The pages opened here are our own.
  chrome = spawn(bin, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', `--user-data-dir=${profile}`, ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank']);
  const url = await new Promise((ok, no) => {
    let text = '';
    chrome.stderr.on('data', d => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) ok(m[0]); });
    chrome.on('error', no);
    chrome.on('exit', () => no(new Error('Chrome stopped: ' + text)));
  });
  ws = new WebSocket(url);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data), w = waiting.get(m.id);
    if (!w) return listeners.forEach(l => l(m));
    waiting.delete(m.id);
    m.error ? w.no(new Error(`${w.method}: ${m.error.message}`)) : w.ok(m.result);
  };
});

after(async () => {
  const gone = new Promise(r => chrome.once('exit', r));
  await cdp('Browser.close').catch(() => chrome.kill());
  await gone;
  server.closeAllConnections();
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/* one fresh tab. The clock is set to just after the last fetch, so the test still works when the saved fares are old. */
async function open(hash, { size = 'desktop', days = 0, timeout, path = BASE } = {}) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp(method, params, sessionId), errors = [];
  const listen = m => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
  };
  listeners.add(listen);
  for (const d of ['Page', 'Runtime', 'Log', 'Network']) await send(d + '.enable');
  const [width, height] = SIZES[size];
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: size === 'phone' });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const R = Date, skew = ${checked + 6e4 + days * 864e5} - R.now();
    globalThis.Date = class extends R { constructor(...a) { a.length ? super(...a) : super(R.now() + skew); } static now() { return R.now() + skew; } };
    ${timeout ? `const t = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = () => t(${timeout});` : ''} }` });
  await send('Page.navigate', { url: origin + path + hash });
  const run = async code => {
    const r = await send('Runtime.evaluate', { expression: `(async () => { const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)], seen = s => !!$(s)?.checkVisibility(); ${code} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (code, what = code) => {
    for (const end = Date.now() + 8000; ;) {
      if (await run(`return !!(${code})`).catch(() => false)) return;
      if (Date.now() > end) assert.fail(`never happened: ${what}. Page says: ${await run('return document.body.innerText.slice(0, 500)')}`);
      await new Promise(r => setTimeout(r, 40));
    }
  };
  return { run, until, send, errors, close: () => { listeners.delete(listen); return cdp('Target.closeTarget', { targetId }); } };
}

const READY = `$('#fares').getAttribute('aria-busy') === 'false' && seen('#fares') && $('.pk-fare .btn') && !$('.wait')`;
const noOverflow = async p => assert.ok(await p.run('return document.documentElement.scrollWidth <= innerWidth'), 'the page scrolls sideways');
const says = (p, text) => p.until(`$('main').innerText.concat($('header').innerText).toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`, text);
const both = (name, run) => { for (const size of Object.keys(SIZES)) test(`${size}: ${name}`, async t => { fake = {}; const tabs = []; try { await run((hash, o) => open(hash, { size, ...o }).then(p => (tabs.push(p), p)), size, t); } finally { fake = {}; for (const p of tabs) await p.close(); } }); };
const withConfig = change => { const c = json('destinations.json'); change(c); return { body: c }; };
const ONE = ids[0], TWO = ids[1];

/* the working page */
both('every destination opens at its link, without errors or sideways scrolling', async go => {
  for (const d of cfg.destinations) {
    const p = await go('#' + d.id);
    await p.until(READY);
    assert.equal(await p.run(`return $('#city').textContent`), d.city);
    assert.equal(await p.run(`return $$('#compare-rows tr').length`), ids.length);
    await p.run(`for (const i of $$('img')) { i.loading = 'eager'; await i.decode(); }`);
    await noOverflow(p);
    assert.deepEqual(p.errors, []);
  }
  const p = await go('');
  await p.until(READY);
  assert.equal(await p.run(`return $('#city').textContent`), cfg.destinations[0].city);
});

test('every booking link on the page is the dated search for a saved fare', async t => {
  const seen = new Set();
  const place = id => id ? cfg.destinations.find(d => d.id === id) : cfg.origin;
  const url = (a, b, fare) => searchUrl({ from: place(a).kiwiPlace, to: place(b).kiwiPlace, currency: cfg.currency, fare });
  for (const id of ids) {
    const right = new Set(saved[id].fares.map(f => url(null, id, f)));
    for (const trip of saved[id].trips) for (const o of trip.options) {
      const stops = [null, ...trip.stops.map(s => s.place), null];
      o.tickets.forEach((f, i) => right.add(url(stops[i], stops[i + 1], f)));
    }
    const p = await open('#' + id);
    await p.until(READY);
    const found = await p.run(`const out = new Set(), take = () => $$('a[href^="https://www.kiwi.com/"]').forEach(a => out.add(a.href));
      for (const bag of [true, false]) for (const direct of $('#nonstop').disabled ? [false] : [true, false]) {
        if ($('#bag').checked !== bag) $('#bag').click(); if ($('#nonstop').checked !== direct) $('#nonstop').click();
        while (!$('#prev').disabled) $('#prev').click();
        for (;;) { for (const d of $$('.day[data-d]').map(b => b.dataset.d)) { $('.day[data-d="' + d + '"]').click(); take(); } if ($('#next').disabled) break; $('#next').click(); }
      } return [...out]`);
    assert.ok(found.length, 'no links found');
    for (const u of found) assert.ok(right.has(u), `${id}: ${u} is not a saved fare`);
    assert.ok(!found.some(u => u.includes('/u/')), 'a short link is on the page');
    found.forEach(u => seen.add(u));
    await p.close();
  }
  t.diagnostic(`${seen.size} different booking links match a saved fare`);
});

both('the calendar, the slider and the choices agree', async go => {
  const p = await go('#' + ONE);
  await p.until(READY);
  const now = () => p.run(`return { date: $('.day[aria-pressed=true]').dataset.d, price: $('.big').textContent.replace(/\\D/g, ''), text: $('#sky-input').getAttribute('aria-valuetext'), at: +$('#sky-input').value, link: $('.pk-fare .btn').href }`);
  const slide = v => p.run(`$('#sky-input').value = ${v}; $('#sky-input').dispatchEvent(new Event('input'))`);
  const a = await now();
  await slide(0);
  const b = await now();
  assert.ok(b.date < a.date && b.link.includes(b.date) && b.text.replace(/\D/g, '').endsWith(b.price));
  await slide(b.at + 1);
  const c = await now();
  assert.ok(c.date > b.date, 'one step right must reach the next day that has a fare');
  await slide(c.at - 1);
  assert.equal((await now()).date, b.date);
  await slide(9999);
  assert.ok((await now()).date > c.date);
  await p.run(`$('#jump').click()`);
  assert.equal((await now()).date, a.date);
});

both('a fare without a checked bag says what the bag adds', async go => {
  const p = await go('#' + ONE);
  await p.until(READY);
  assert.equal(await p.run(`return seen('.bag-warn')`), false);
  await p.run(`$('#bag').click()`);
  const plain = saved[ONE].fares.filter(f => !f.included[2] && f.bag === 0);
  assert.ok(plain.length, 'the test needs a saved fare without a bag');
  assert.match(await p.run(`return $('.bag-warn').innerText`), /No checked bag in this price/);
  await p.run(`$('.bag-warn button').click()`);
  assert.deepEqual(await p.run(`return [$('#bag').checked, seen('.bag-warn'), document.activeElement.id]`), [true, false, 'bag']);
});

both('the price label compares only fares with the same choices, and keeps its room when there is none', async go => {
  const p = await go('#' + ONE);
  await p.until(READY);
  const look = q => q.run(`return { text: $('.deal').textContent, height: $('.deal').getBoundingClientRect().height, fits: $('.deal').scrollHeight <= $('.deal').clientHeight, date: $('.day[aria-pressed=true]').dataset.d }`);
  let height, labels = 0;
  for (const [bag, direct] of [[1, true], [1, false], [0, false], [0, true]]) {
    await p.run(`if ($('#bag').checked !== ${!!bag}) $('#bag').click(); if ($('#nonstop').checked !== ${direct}) $('#nonstop').click(); $('#jump').click()`);
    const group = perDay(saved[ONE].fares.filter(f => f.bag === bag && (!direct || isNonstop(f))));
    for (const at of [null, 0, 9999]) {
      if (at !== null) await p.run(`$('#sky-input').value = ${at}; $('#sky-input').dispatchEvent(new Event('input'))`);
      const now = await look(p);
      assert.equal(now.text, dealLabel(group.find(f => day(f.out.dep) === now.date), group) ?? '');
      assert.ok(now.fits, 'the label is cut off');
      assert.equal(now.height, height ??= now.height);
      if (now.text) labels++;
    }
  }
  assert.ok(labels > 0, 'the test needs a date with a label');

  const few = structuredClone(saved[ONE]), days = [...new Set(few.fares.map(f => day(f.out.dep)))].slice(0, 13);
  few.fares = few.fares.filter(f => days.includes(day(f.out.dep)));
  fake = { [`data/${ONE}.json`]: { body: few } };
  const q = await go('#' + ONE);
  await q.until(READY);
  const none = await look(q);
  assert.deepEqual([none.text, none.height], ['', height]);
});

both('the words above the price label never contradict it, also when many dates cost the same', async go => {
  const d = structuredClone(saved[ONE]), first = perDay(d.fares.filter(f => f.bag === 1 && isNonstop(f))).slice(0, 20);
  assert.equal(first.length, 20, 'the test needs 20 dates');
  // 4 dates at 100, 10 at 200, 6 at 300: 200 is in the cheapest third, but only 30% of the dates cost more.
  d.fares = first.map((f, i) => ({ ...f, price: i < 4 ? 100 : i < 14 ? 200 : 300 }));
  fake = { [`data/${ONE}.json`]: { body: d } };
  const p = await go('#' + ONE);
  await p.until(READY);
  const at = async i => { await p.run(`$('#sky-input').value = ${nightsBetween(d.window.from, first[i].out.dep)}; $('#sky-input').dispatchEvent(new Event('input'))`); return p.run(`return [$('.verdict-line').textContent, $('.deal').textContent]`); };
  assert.deepEqual(await at(0), ['Lowest fare for these choices', 'Cheaper than 80% of the 20 priced dates in this window']);
  assert.deepEqual(await at(10), ['Typical for this window', 'Cheaper than 30% of the 20 priced dates in this window']);
  assert.deepEqual(await at(19), ['Higher than most dates', '']);
});

both('a trip on separate tickets shows its risk', async go => {
  const d = cfg.destinations.find(d => d.trips.length);
  const p = await go('#' + d.id);
  await p.until(READY);
  assert.match(await p.run(`return $('.badge').innerText`), /(high|medium|lower) risk[^]*Shortest gap between two tickets is \d+h/i);
});

both('"Compare all" lands on the comparison', async go => {
  for (const d of cfg.destinations) {
    const p = await go('#' + d.id);
    await p.until(READY);
    await p.run(`$('#to-compare').click(); await new Promise(r => setTimeout(r, 300))`);
    const top = await p.run(`return $('#compare-title').getBoundingClientRect().top`);
    assert.ok(top >= 0 && top < 200, `${d.id}: the title is at ${top}`);
  }
});

/* switches */
both('every feature can be switched off, and leaves nothing behind', async go => {
  const parts = { priceTimeline: '#sky', monthlyBest: '#cheap-list', itineraries: '#trips-list', comparison: '#compare', photos: '#hero', bagWarning: '.bag-warn', splitTicketRisk: '.badge', dealScore: '.deal' };
  const trip = cfg.destinations.find(d => d.trips.length).id;
  const look = async () => {
    const p = await go('#' + trip);
    await p.until(READY.replace(" && !$('.wait')", ''));
    const plain = saved[trip].fares.find(f => f.bag === 0 && !f.included[2]);
    if (plain) await p.run(`$('#bag').click()`);
    const shown = await p.run(`return Object.fromEntries(Object.entries(${JSON.stringify(parts)}).map(([k, s]) => [k, seen(s)]))`);
    shown.bagWarning ||= !plain || await p.run(`for (const b of $$('.day[data-d]')) { $('.day[data-d="' + b.dataset.d + '"]').click(); if (seen('.bag-warn')) return true; } return false`);
    await noOverflow(p);
    assert.deepEqual(p.errors, []);
    return { p, shown };
  };
  assert.deepEqual(Object.values((await look()).shown), Object.keys(parts).map(() => true));
  fake = { 'destinations.json': withConfig(c => { for (const k in parts) c.features[k] = false; }) };
  const { p, shown } = await look();
  if (!saved[trip].fares.some(f => f.bag === 0 && !f.included[2])) shown.bagWarning = false;
  assert.deepEqual(Object.values(shown), Object.keys(parts).map(() => false));
  assert.deepEqual(await p.run(`return $$('section').filter(s => s.checkVisibility()).map(s => s.getAttribute('aria-labelledby'))`), ['pick-date', 'about-title']);
  assert.equal(await p.run(`return seen('#to-compare')`), false);
});

both('a switched-off destination leaves no link, no trip and a helpful page', async go => {
  const trip = cfg.destinations.find(d => d.trips.length), via = trip.trips[0].stops.find(s => s.place !== trip.id).place;
  fake = { 'destinations.json': withConfig(c => { c.destinations.find(d => d.id === via).enabled = false; }) };
  const p = await go('#' + trip.id);
  await p.until(READY);
  assert.deepEqual(await p.run(`return [$$('#pick option').filter(o => o.value === '${via}').length, $$('a[href="#${via}"]').length, $$('#compare-rows tr').length, $$('.trip').length, $$('.badge').length]`), [0, 0, ids.length - 1, 1, 0]);
  const q = await go('#' + via);
  await says(q, 'not on this site');
  assert.ok(await q.run(`return $$('.others a').length === ${ids.length - 1} && !seen('#fares')`));
  await noOverflow(q);
  fake = { 'destinations.json': withConfig(c => c.destinations.forEach(d => { d.enabled = d.id === trip.id; })) };
  const r = await go('');
  await r.until(READY.replace(" && !$('.wait')", ''));
  assert.deepEqual(await r.run(`return [$('#city').textContent, seen('#compare'), seen('#to-compare')]`), [trip.city, false, false]);
});

/* addresses */
both('any text in the link is handled, and capitals work', async go => {
  for (const bad of ['#atlantis', '#%E0%A4%A', '#<img src=x onerror=alert(1)>', '#' + 'x'.repeat(5000), '#__proto__']) {
    const p = await go(bad);
    await says(p, 'not on this site');
    await p.until(`!$('.wait')`);
    assert.equal(await p.run(`return $$('main img').length`), 0);
    await noOverflow(p);
    await p.run(`$('.others a').click()`);
    await p.until(READY);
    assert.deepEqual(p.errors, []);
  }
  const p = await go('#' + TWO.toUpperCase() + '%20');
  await p.until(READY);
  assert.equal(await p.run(`return $('#pick').value`), TWO);
});

both('a missing address shows the 404 page at any depth', async go => {
  for (const path of ['nope', 'a/b/c.html']) {
    const p = await go('', { path: BASE + path });
    await p.until(`$('h1')?.textContent === 'No flight to this page'`);
    // load() rejects when a font file is missing. document.fonts.status says "loaded" before loading starts, so it proves nothing.
    assert.deepEqual(await p.run(`return (await Promise.all([...document.fonts].map(f => f.load()))).map(f => f.status)`), ['loaded', 'loaded']);
    await noOverflow(p);
    await p.run(`$('a').click()`);
    await p.until(READY);
  }
});

/* waiting and failing */
both('a slow file shows placeholders, then a timeout with a way to try again', async go => {
  fake = { [`data/${ONE}.json`]: 'hang' };
  const p = await go('#' + ONE, { timeout: 1500 });
  await p.until(`seen('.bone') && $('#fares').inert && $('.wait') && $('#lede').textContent === 'Loading fares.'`);
  await noOverflow(p);
  await says(p, 'took too long to answer');
  assert.equal(await p.run(`return seen('.bone')`), false);
  fake = {};
  await p.run(`$('#notice button').click()`);
  await p.until(READY);
});

both('nothing jumps when a file arrives late', async go => {
  for (const late of ['app.mjs', 'destinations.json', `data/${ONE}.json`, 'fonts/BarlowCondensed-Bold.woff2']) {
    fake = { [late]: 'late' };
    const p = await go('');
    await p.until(READY);
    await p.run('await document.fonts.ready; await new Promise(r => setTimeout(r, 200))');
    const shift = await p.run(`return new Promise(r => { let sum = 0; new PerformanceObserver(l => { for (const e of l.getEntries()) sum += e.value; }).observe({ type: 'layout-shift', buffered: true }); setTimeout(() => r(sum), 100); })`);
    assert.ok(shift < 0.05, `${late}: layout shift is ${shift}`);
  }
});

both('missing, broken and wrong fare files each say so and offer a way on', async go => {
  const bad = change => { const d = structuredClone(saved[ONE]); change(d); return { body: d }; };
  const cases = [
    [{ status: 404 }, 'No fares have been saved', '.others a'],
    [{ status: 500 }, 'answered with an error (HTTP 500)', '#notice button'],
    [{ body: '{"destination":' }, 'saved file is damaged', '#notice button'],
    [{ body: 'null' }, 'saved file is damaged', '#notice button'],
    [bad(d => { d.currency = 'EUR'; }), 'saved file is damaged', '#notice button'],
    [bad(d => { delete d.fares[0].out.flights; }), 'saved file is damaged', '#notice button'],
    [bad(d => { d.fares[0].price = '100'; d.fares[1].included = null; }), 'saved file is damaged', '#notice button'],
    [bad(d => { d.fares = []; }), 'has already departed', '.others a'],
  ];
  for (const [f, text, wayOn] of cases) {
    fake = { [`data/${ONE}.json`]: f };
    const p = await go('#' + ONE);
    await says(p, text);
    await p.until(`!$('.wait')`);
    assert.ok(await p.run(`return seen('${wayOn}') && !seen('#fares') && $('#notice a[href="${routeUrl(cfg.origin.kiwiPlace, cfg.destinations[0].kiwiPlace)}"]') !== null`), text);
    await noOverflow(p);
  }
});

both('a failed row in the comparison can be tried again without losing the page', async go => {
  fake = { [`data/${TWO}.json`]: { status: 503 } };
  const p = await go('#' + ONE);
  await p.until(READY);
  await p.run(`$('#sky-input').value = 0; $('#sky-input').dispatchEvent(new Event('input'))`);
  const at = await p.run(`return $('.day[aria-pressed=true]').dataset.d`);
  fake = {};
  await p.run(`$('#compare-rows button').click()`);
  await p.until(`!$('#compare-rows button')`);
  assert.equal(await p.run(`return $('.day[aria-pressed=true]').dataset.d`), at);
});

both('going offline is named, and the page recovers by itself', async go => {
  const net = offline => ({ offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  fake = { [`data/${TWO}.json`]: { status: 503 } };
  const p = await go('#' + ONE);
  await p.until(READY);
  await p.send('Network.emulateNetworkConditions', net(true));
  await p.run(`$('#compare-rows button').click(); location.hash = '${TWO}'`);
  await says(p, 'You are offline');
  fake = {};
  await p.send('Network.emulateNetworkConditions', net(false));
  await p.until(READY);
  assert.equal(await p.run(`return $('#pick').value`), TWO);
});

both('old fares are marked, and departed ones are never shown', async go => {
  const p = await go('#' + ONE, { days: 20 });
  await p.until(READY);
  await says(p, 'days old');
  const first = await p.run(`while (!$('#prev').disabled) $('#prev').click(); return $('.day[data-d]').dataset.d`);
  assert.ok(first >= new Date(checked + 19 * 864e5).toISOString().slice(0, 10), first);
  const q = await go('#' + ONE, { days: 400 });
  await says(q, 'has already departed');
  assert.equal(await q.run(`return seen('#fares')`), false);
});

both('choices that match nothing say so, and one button brings the fares back', async go => {
  const d = structuredClone(saved[ONE]);
  d.fares = d.fares.filter(f => f.bag === 0);
  fake = { [`data/${ONE}.json`]: { body: d } };
  const p = await go('#' + ONE);
  await says(p, 'No fare matches');
  await noOverflow(p);
  assert.equal(await p.run(`return seen('#sky')`), false);
  await p.run(`$('#fare button').click()`);
  await p.until(READY);
});

both('a missing or wrong destination list, script or photo never leaves a dead page', async go => {
  for (const f of [{ status: 500 }, { body: '[' }, { body: {} }, withConfig(c => { c.features.typo = true; })]) {
    fake = { 'destinations.json': f };
    const p = await go('');
    await says(p, 'destination list could not be loaded');
    fake = {};
    await p.run(`$('#notice button').click()`);
    await p.until(READY);
  }
  for (const f of ['app.mjs', 'fares.mjs']) {
    fake = { [f]: { status: 404 } };
    const p = await go('');
    await says(p, 'could not start');
    assert.ok(await p.run(`return seen('#notice button')`));
  }
  const pic = cfg.destinations[0].images[0];
  fake = { [pic.src]: { status: 404 }, [pic.small]: { status: 404 } };
  const p = await go('');
  await p.until(READY);
  await p.until(`!seen('#hero')`);
});
