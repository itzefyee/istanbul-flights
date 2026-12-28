// Run with: node --test test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { FEATURES, bagGap, compact, idFromHash, isNonstop, readResult, searchUrl, splitByRoute, splitRisk, toFare, tripLegs, tripTotal, upcoming, validateConfig, validateData, visibleConfig } from './fares.mjs';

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

test('a failed or empty fetch exits with an error and keeps the old file', () => {
  const old = existsSync(file('data/istanbul.json')) && readFileSync(file('data/istanbul.json'), 'utf8');
  for (const [body, message] of [['{"error":"Something went wrong.","itineraries":[]}', /went wrong/], ['{"currency":"MYR","itineraries":[]}', /no fares/]]) {
    const stub = `globalThis.setTimeout=(f,ms)=>setImmediate(f);globalThis.fetch=async()=>new Response('data: {"result":{"structuredContent":${body}}}')`;
    const run = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(stub), 'fetch-fares.mjs', 'istanbul'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, message);
  }
  assert.equal(existsSync(file('data/istanbul.json')) && readFileSync(file('data/istanbul.json'), 'utf8'), old);
});
