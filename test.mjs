// Run with: node --test test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FEATURES, addDays, bagGap, compact, dealLabel, idFromHash, isNonstop, percentile, readResult, searchUrl, splitByRoute, splitRisk, toFare, tripLegs, tripTotal, upcoming, validateConfig, validateData, visibleConfig } from './fares.mjs';

const file = p => new URL(p, import.meta.url);
const read = p => JSON.parse(readFileSync(file(p), 'utf8'));
const config = () => read('destinations.json');

const leg = (dep, arr, ...hops) => ({
  departureTime: dep + ':00', arrivalTime: arr + ':00', durationSeconds: 36000,
  segments: hops.map(([carrier, flightNumber, from, to]) => ({ carrier, carrierName: carrier + ' Air', flightNumber, from, to })),
});
const raw = (price, dep = '2027-01-10T09:00', checkedBag = 1) => ({
  price, baggage: { personalItem: 1, cabinBag: 1, checkedBag },
  outbound: leg(dep, dep.replace('T09', 'T16'), ['TK', 'TK63', 'KUL', 'IST']),
  inbound: leg('2027-01-17T17:00', '2027-01-18T08:00', ['PC', 'PCPC7615', 'SAW', 'DOH'], ['QR', 'QR1', 'DOH', 'KUL']),
});
const route = { bag: 1, from: ['KUL'], to: ['IST', 'SAW'], airlines: {} };
const fare = (price, dep, bag = 1) => toFare(raw(price, dep, bag), { ...route, bag });

test('destinations.json is valid, and mistakes are named', () => {
  validateConfig(config());
  const broken = change => { const c = config(); change(c); return () => validateConfig(c); };
  assert.throws(broken(c => { c.destinations[0].airports = ['Istanbul']; }), /istanbul.*airports/);
  assert.throws(broken(c => { c.destinations[1].id = 'istanbul'; }), /used twice/);
  assert.throws(broken(c => { c.destinations[1].trips[0].stops[0].place = 'paris'; }), /"paris" is not a destination/);
  assert.throws(broken(c => { delete c.destinations[0].images[0].credit; }), /credit is missing/);
  assert.throws(broken(c => { c.nights = [8, 7]; }), /nights/);
  assert.throws(broken(c => { c.features.typo = true; }), /"typo" is not a feature/);
  assert.throws(broken(c => { c.features.photos = 'no'; }), /photos must be true or false/);
  assert.throws(broken(c => { c.destinations.forEach(d => { d.enabled = false; }); }), /at least one/);
});

test('switches: off means gone, and a missing switch means on', () => {
  const c = config();
  delete c.features;
  assert.deepEqual(Object.values(visibleConfig(c).features), FEATURES.map(() => true));
  c.destinations.find(d => d.id === 'istanbul').enabled = false;
  const seen = visibleConfig(c);
  assert.ok(!seen.destinations.some(d => d.id === 'istanbul'));
  assert.deepEqual(seen.destinations.find(d => d.id === 'budapest').trips, []); // it stops in Istanbul
  c.destinations.forEach(d => { d.enabled = d.id === 'budapest'; });
  assert.equal(visibleConfig(c).features.comparison, false); // nothing to compare with
});

test('a destination id is read from any link text', () => {
  assert.equal(idFromHash(''), '');
  assert.equal(idFromHash('#Istanbul%20'), 'istanbul');
  assert.equal(idFromHash('#%E0%A4%A'), 'not-a-valid-link');
});

test('a bag warning compares fares that leave the same day', () => {
  const plain = fare(100, undefined, 0), bagged = fare(180), other = fare(110, '2027-01-11T09:00');
  assert.deepEqual(bagGap(plain, [plain, bagged, other]), { bagged, extra: 80 });
  assert.deepEqual(bagGap(plain, [plain, other]), { bagged: null, extra: null });
  assert.equal(bagGap(bagged, [plain, bagged]), null);
});

test('split-ticket risk comes from the shortest gap and any airport change', () => {
  const leg = (dep, arr, from, to) => ({ dep, arr, flights: [['X', 'X1', from, to]] });
  const trip = (leave, from = 'IST') => ({ tickets: [{ out: leg('2027-01-01T08:00', '2027-01-01T14:00', 'KUL', 'IST') }, { out: leg(leave, '2027-01-09T10:00', from, 'BUD') }] });
  assert.deepEqual(splitRisk(trip('2027-01-01T19:59')), { level: 'high', min: 359, change: false });
  assert.equal(splitRisk(trip('2027-01-01T20:00')).level, 'medium');
  assert.equal(splitRisk(trip('2027-01-02T14:00')).level, 'lower');
  assert.deepEqual(splitRisk(trip('2027-01-03T14:00', 'SAW')), { level: 'medium', min: 2880, change: true });
  assert.equal(splitRisk({ tickets: [fare(1)] }), null);
});

test('every fetched file matches the destination list', () => {
  const c = config();
  for (const d of c.destinations) if (existsSync(file(`data/${d.id}.json`))) validateData(read(`data/${d.id}.json`), d, c.currency);
});

test('a Kiwi failure is never read as "no flights"', () => {
  const reply = r => ({ result: { structuredContent: r } });
  assert.throws(() => readResult(reply({ currency: null, itineraries: [], error: 'Something went wrong.' }), 'MYR'), /went wrong/);
  assert.throws(() => readResult(reply({ currency: 'EUR', itineraries: [] }), 'MYR'), /asked for MYR/);
  assert.throws(() => readResult(null, 'MYR'), /unexpected/);
  assert.deepEqual(readResult(reply({ currency: 'MYR', itineraries: [], error: null }), 'MYR'), []);
});

test('a fare is rounded and trimmed, and bad ones are refused', () => {
  const airlines = {}, f = toFare(raw(2587.13), { ...route, airlines });
  assert.equal(f.price, 2587);
  assert.deepEqual(f.out, { dep: '2027-01-10T09:00', arr: '2027-01-10T16:00', min: 600, flights: [['TK', 'TK63', 'KUL', 'IST']] });
  assert.equal(f.back.flights[0][1], 'PC7615');
  assert.equal(airlines.TK, 'TK Air');
  assert.equal(isNonstop(f), false);
  assert.throws(() => toFare(raw(0), route), /price/);
  assert.throws(() => toFare(raw(100, undefined, 0), route), /bag/);
  assert.throws(() => toFare(raw(100), { ...route, to: ['BUD'] }), /KUL-IST is not/);
});

test('a fare that uses another airport of either city is left out, not fatal', () => {
  const at = (it, side, i, end, code) => { it[side].segments.at(i)[end] = code; return it; };
  const good = raw(300), wrongHome = at(raw(100), 'inbound', -1, 'to', 'SZB'), wrongAway = at(raw(100), 'outbound', -1, 'to', 'XXX');
  const { onRoute, offRoute } = splitByRoute([wrongHome, good, wrongAway], route.from, route.to);
  assert.deepEqual(onRoute, [good]); // IST in, SAW out: two airports of one city are fine
  assert.deepEqual(offRoute, ['KUL-IST / SAW-SZB', 'KUL-XXX / SAW-KUL']);
  assert.throws(() => toFare(wrongHome, route), /SAW-SZB is not/);
});

test('compact keeps the cheapest fare per day and bag choice', () => {
  const kept = compact([fare(300), fare(200), fare(150, undefined, 0), fare(400, '2027-01-11T09:00')]);
  assert.deepEqual(kept.map(f => [f.bag, f.price]).sort(), [[0, 150], [1, 200], [1, 400]]);
});

test('departed fares and trips are dropped', () => {
  const early = fare(200), late = fare(400, '2027-01-11T09:00');
  const data = { fares: [early, late], trips: [{ id: 't', options: [{ tickets: [early] }, { tickets: [late] }] }] };
  const left = upcoming(data, '2027-01-10T09:01');
  assert.deepEqual(left.fares, [late]);
  assert.equal(left.trips[0].options.length, 1);
});

test('a trip adds up its tickets and puts the legs in travel order', () => {
  const home = fare(2000), hop = { ...fare(150, '2027-01-12T09:00'), back: undefined };
  const option = { tickets: [home, hop] };
  assert.equal(tripTotal(option), 2150);
  assert.deepEqual(tripLegs(option).map(l => l.leg.dep), ['2027-01-10T09:00', '2027-01-12T09:00', '2027-01-17T17:00']);
});

test('links are dated searches', () => {
  assert.equal(searchUrl({ from: 'kuala-lumpur-malaysia', to: 'istanbul-turkey', currency: 'MYR', fare: fare(1) }),
    'https://www.kiwi.com/en/search/results/kuala-lumpur-malaysia/istanbul-turkey/2027-01-10/2027-01-17/?currency=MYR&sortBy=price&bags=0.1-');
});

test('a percentile is the share of dates that cost more, rounded down', () => {
  const fares = [100, 200, 200, 300].map(p => fare(p));
  assert.deepEqual(fares.map(f => percentile(f, fares)), [75, 25, 25, 0]); // the same price is not cheaper
  assert.equal(percentile(fares[0], [100, 200, 300].map(p => fare(p))), 66);
  assert.equal(percentile(fares[0], []), 0);
});

test('a price label needs 14 priced dates and a price that beats another date', () => {
  const dates = (n, price) => Array.from({ length: n }, (_, i) => fare(price(i), addDays('2027-01-01', i) + 'T09:00'));
  const some = dates(20, i => 100 + i);
  assert.equal(dealLabel(some[0], some), 'Cheaper than 95% of the 20 priced dates in this window');
  assert.equal(dealLabel(some[19], some), null); // the highest fare beats nothing
  assert.equal(dealLabel(some[0], some.slice(0, 14)), 'Cheaper than 92% of the 14 priced dates in this window');
  assert.equal(dealLabel(some[0], some.slice(0, 13)), null);
  assert.equal(dealLabel(some[0], some.slice(0, 1)), null);
  assert.equal(dealLabel(some[0], []), null);
  const flat = dates(20, () => 100);
  assert.equal(dealLabel(flat[0], flat), null); // every date ties
  const oneDay = Array.from({ length: 20 }, (_, i) => fare(100 + i));
  assert.equal(dealLabel(oneDay[0], oneDay), null); // 20 fares, but one date
});

/* fetching: always in a copy of the project and with a fake Kiwi, so no test calls Kiwi or touches the real cache, history or fares */
const COPIED = ['fetch-fares.mjs', 'fares.mjs', 'destinations.json', 'data/tokyo.json'];
async function project(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fares-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of COPIED) cpSync(file(f), join(dir, f));
  const mod = await import(pathToFileURL(join(dir, 'fetch-fares.mjs')));
  const cache = join(dir, '.raw/cache'), dest = validateConfig(config()).destinations.find(d => d.id === 'tokyo');
  const text = p => existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : null;
  // One fetch of Tokyo with a clock that only moves when the script waits.
  const clock = { at: Date.parse('2027-01-01T00:00:00Z') };
  const run = (call, extra) => mod.fetchDestination(dest, mod.makeKiwi({ call, now: () => clock.at, sleep: async ms => { clock.at += ms; }, log: () => {}, ...extra }));
  return { dir, mod, cache, clock, run, text, files: () => existsSync(cache) ? readdirSync(cache) : [] };
}
const reply = (args, itineraries) => ({ result: { structuredContent: { currency: args.currency, itineraries } } });
const wentWrong = { result: { structuredContent: { currency: null, itineraries: [], error: 'Something went wrong.' } } };
const iso = d => d.split('/').reverse().join('-');
const toTokyo = args => {
  const it = raw(1000 + args.adults_hold_bags[0], iso(args.departureDate) + 'T09:00', args.adults_hold_bags[0]);
  it.outbound.segments.at(-1).to = it.inbound.segments[0].from = 'NRT';
  return reply(args, [it]);
};

test('a fetch that fails part way keeps its answers, and the next run asks only for the rest', async t => {
  const p = await project(t), before = p.text('data/tokyo.json'), asked = [];
  const FAILS_AT = 10;
  await assert.rejects(p.run(async args => { asked.push(JSON.stringify(args)); return asked.length < FAILS_AT ? toTokyo(args) : wentWrong; }), /went wrong/);
  const good = asked.slice(0, FAILS_AT - 1);
  assert.equal(new Set(asked.slice(FAILS_AT - 1)).size, 1); // it stops at the search that failed
  assert.equal(p.files().length, FAILS_AT - 1); // "Something went wrong" is never cached
  assert.equal(p.text('data/tokyo.json'), before);
  assert.equal(p.text('data/history/tokyo.csv'), null);

  const second = [];
  const all = await p.run(async args => { second.push(JSON.stringify(args)); return toTokyo(args); });
  assert.equal(second.length, all.searches - good.length);
  assert.ok(second.length > 0 && !second.some(a => good.includes(a)));
  assert.equal(JSON.parse(p.text('.raw/tokyo.json')).length, all.searches); // reused answers can still be traced
  validateData(JSON.parse(p.text('data/tokyo.json')), config().destinations.find(d => d.id === 'tokyo'), 'MYR');
  // Fares are as old as the oldest answer in them, not as new as the last run.
  assert.equal(JSON.parse(p.text('data/tokyo.json')).checkedAt, '2027-01-01T00:00:00.000Z');
});

test('the cache is reused for 12 hours, and not when it is old, damaged or refused with --fresh', async t => {
  const p = await project(t);
  let calls = 0;
  const call = async args => { calls++; return toTokyo(args); };
  const count = async extra => { calls = 0; const r = await p.run(call, extra); return [calls, r.searches]; };
  const [first, searches] = await count();
  assert.equal(first, searches);
  assert.deepEqual(await count(), [0, searches]);
  assert.deepEqual(await count({ fresh: true }), [searches, searches]);

  const bad = ['', '{"at":', 'null', '[]', '{}'], names = p.files();
  bad.forEach((body, i) => writeFileSync(join(p.cache, names[i]), body));
  const edit = (i, change) => { const f = join(p.cache, names[i]), c = JSON.parse(readFileSync(f, 'utf8')); change(c); writeFileSync(f, JSON.stringify(c)); };
  edit(5, c => { c.itineraries = [null]; });
  edit(6, c => { c.itineraries[0].price = 'x'; });
  edit(7, c => { c.at = '2099-01-01T00:00:00Z'; }); // from the future
  assert.deepEqual(await count(), [bad.length + 3, searches]);
  assert.deepEqual(await count(), [0, searches]); // and the damaged ones are repaired

  p.clock.at += 12 * 36e5;
  assert.deepEqual(await count(), [searches, searches]);
});

test('an answer with a fare that cannot be read is not cached', async t => {
  const p = await project(t);
  await assert.rejects(p.run(async args => { const r = toTokyo(args); r.result.structuredContent.itineraries[0].price = 0; return r; }), /valid price/);
  assert.deepEqual(p.files(), []);
});

test('waits double from 3 to 60 seconds, and a search gives up within 15 minutes', async t => {
  const p = await project(t), waits = [];
  let calls = 0;
  const kiwi = random => p.mod.makeKiwi({ call: async () => { calls++; throw new Error('Kiwi: HTTP 429'); }, now: () => p.clock.at, sleep: async ms => { waits.push(ms); p.clock.at += ms; }, random, log: () => {} });
  const start = p.clock.at;
  await assert.rejects(kiwi(() => 1).search({ currency: 'MYR' }, x => x), /HTTP 429 \(after \d+ tries/);
  assert.deepEqual(waits.slice(0, 7), [3000, 6000, 12000, 24000, 48000, 60000, 60000]);
  assert.equal(calls, waits.length + 1);
  const spent = p.clock.at - start;
  assert.ok(spent <= 9e5 && spent > 9e5 - 6e4, String(spent));
  waits.length = 0;
  await assert.rejects(kiwi(() => 0).search({ currency: 'MYR' }, x => x));
  assert.deepEqual(waits.slice(0, 2), [2400, 4800]); // jitter only shortens a wait
});

test('each new set of prices is added to the history once', async t => {
  const p = await project(t), call = async args => toTokyo(args);
  await p.run(call);
  const one = p.text('data/history/tokyo.csv'), fares = JSON.parse(p.text('data/tokyo.json')).fares;
  const lines = one.trimEnd().split('\n');
  assert.equal(lines[0], 'checkedAt,departure,bag,nonstop,price');
  assert.deepEqual(lines.slice(1), fares.map(f => `2027-01-01T00:00:00.000Z,${f.out.dep.slice(0, 10)},${f.bag},${+isNonstop(f)},${f.price}`));
  await p.run(call); // all from the cache: the same prices, not a second snapshot
  assert.equal(p.text('data/history/tokyo.csv'), one);
  p.clock.at += 7 * 864e5;
  await p.run(call);
  const two = p.text('data/history/tokyo.csv');
  assert.ok(two.startsWith(one));
  assert.equal(two.trimEnd().split('\n').length, 1 + 2 * fares.length);
});

test('the command: a failed or empty fetch exits with an error and keeps the old file', async t => {
  const p = await project(t), old = p.text('data/tokyo.json');
  const cli = (body, ...args) => {
    // Waiting takes no time, but the clock still moves.
    const stub = `let skew=0;const now=Date.now;Date.now=()=>now()+skew;globalThis.setTimeout=(f,ms)=>{skew+=ms;return setImmediate(f)};globalThis.fetch=async()=>new Response('data: {"result":{"structuredContent":${body}}}')`;
    return spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub), 'fetch-fares.mjs', ...args], { cwd: p.dir, encoding: 'utf8' });
  };
  for (const [body, message] of [['{"error":"Something went wrong.","itineraries":[]}', /went wrong/], ['{"currency":"MYR","itineraries":[]}', /no fares/]]) {
    const run = cli(body, 'tokyo');
    assert.equal(run.status, 1);
    assert.match(run.stderr, message);
  }
  for (const args of [[], ['atlantis'], ['tokyo', '--frsh'], ['--fresh']]) {
    const run = cli('{}', ...args);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^Usage: /);
  }
  assert.equal(p.text('data/tokyo.json'), old);
  assert.equal(p.text('data/history/tokyo.csv'), null);
});
