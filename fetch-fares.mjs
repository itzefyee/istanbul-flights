// Usage: node fetch-fares.mjs <destination id | all> [--fresh]
// Writes data/<id>.json only after every search for that destination has succeeded.
// Each good answer is kept in .raw/cache/ for 12 hours, so a run that failed carries on where it stopped. --fresh asks again.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addDays, cheapest, compact, day, isNonstop, localTime, nightsBetween, perDay, readResult, settings, splitByRoute, toFare, tripTotal, validateConfig } from './fares.mjs';

const ROOT = new URL('./', import.meta.url);
const cfg = validateConfig(JSON.parse(readFileSync(new URL('destinations.json', ROOT), 'utf8')));
// Kiwi throttles: a search may fail many times in a row and then work, so go one at a time and keep trying, more slowly each time.
const GAP_MS = 1500, RETRY_MS = 3000, MAX_RETRY_MS = 60000, GIVE_UP_MS = 15 * 6e4;
const CACHE_MS = 12 * 36e5;
const TRIP_STARTS = 5;
const wait = ms => new Promise(r => setTimeout(r, ms));
const kiwiDate = s => s.split('-').reverse().join('/');
const kiwiPlace = p => p.airports.length === 1 ? p.airports[0] : p.city;

async function callKiwi(args) {
  const res = await fetch('https://mcp.kiwi.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search-flight', arguments: args } }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('Kiwi: HTTP ' + res.status);
  const line = (await res.text()).split('\n').find(l => l.startsWith('data:'));
  return JSON.parse(line?.slice(5) ?? 'null');
}

// The searches of one fetch. Tests pass their own call, clock and wait, so they never reach Kiwi.
export function makeKiwi({ call = callKiwi, now = Date.now, sleep = wait, random = Math.random, log = text => process.stderr.write(text), fresh = false } = {}) {
  const raw = [];
  let reused = 0, oldest = Infinity;

  async function ask(args) {
    const start = now();
    for (let n = 1; ; n++) {
      try { return readResult(await call(args), args.currency); } catch (e) {
        const ms = Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** (n - 1)) * (0.8 + 0.2 * random());
        if (now() - start + ms > GIVE_UP_MS) throw new Error(`${e.message} (after ${n} tries, ${JSON.stringify(args)})`);
        await sleep(ms);
      }
    }
  }
  const done = (args, itineraries, at) => {
    raw.push({ args, itineraries });
    oldest = Math.min(oldest, at);
    log(`\r${raw.length} searches done, ${reused} from the cache `);
  };

  // parse turns the answer into fares. It runs before the answer is cached, so one that cannot be read is never kept.
  async function search(args, parse) {
    const path = `.raw/cache/${createHash('sha256').update(JSON.stringify(args)).digest('hex')}.json`;
    if (!fresh) try {
      const saved = JSON.parse(readFileSync(new URL(path, ROOT), 'utf8')), at = Date.parse(saved.at), age = now() - at;
      if (age >= 0 && age < CACHE_MS) {
        const out = parse(saved.itineraries);
        reused++;
        done(args, saved.itineraries, at);
        return out;
      }
    } catch { /* missing or damaged: ask Kiwi */ }
    const itineraries = await ask(args), at = now(), out = parse(itineraries);
    save(path, JSON.stringify({ at: new Date(at).toISOString(), args, itineraries }));
    done(args, itineraries, at);
    await sleep(GAP_MS);
    return out;
  }
  return { search, raw, now, reused: () => reused, checkedAt: () => new Date(oldest).toISOString() };
}

async function inTurn(items, run) {
  const out = [];
  for (const i of items) out.push(await run(i));
  return out;
}

export async function fetchDestination(dest, kiwi) {
  const { nights, windowDays } = settings(cfg, dest);
  const from = day(localTime(cfg.origin.timeZone, new Date(kiwi.now()))), to = addDays(from, windowDays - 1);
  const airlines = {}, skipped = [];
  const weeks = [];
  for (let d = from; d <= to; d = addDays(d, 7)) weeks.push({ departureDate: kiwiDate(d), departureDateTo: kiwiDate(addDays(d, 6) < to ? addDays(d, 6) : to) });

  const search = (a, b, bag, extra) => kiwi.search({
    flyFrom: kiwiPlace(a), flyTo: kiwiPlace(b), currency: cfg.currency, adults: 1, cabinClass: 'M',
    adults_hold_bags: [bag], allow_self_transfer: false, ...extra,
  }, itineraries => {
    const { onRoute, offRoute } = splitByRoute(itineraries, a.airports, b.airports);
    const fares = onRoute.map(it => toFare(it, { bag, from: a.airports, to: b.airports, airlines }));
    skipped.push(...offRoute);
    return fares;
  });
  const stay = (min, max) => ({ nights_in_dst_from: min, nights_in_dst_to: max });

  // The fastest flights show whether the route has any non-stop at all, which saves dozens of searches when it has none.
  const fastest = await inTurn(weeks.filter((_, i) => i % 4 === 0), w => search(cfg.origin, dest, 0, { ...w, ...stay(...nights), sort: 'duration' }));
  const nonstop = fastest.flat().some(isNonstop);
  console.error(`${dest.id}: non-stop ${nonstop ? 'yes' : 'no'}, ${weeks.length} weeks to search`);

  const jobs = weeks.flatMap(w => [0, 1].flatMap(bag => [{ w, bag }, ...(nonstop ? [{ w, bag, direct: { max_sector_stopovers: 0 } }] : [])]));
  const fares = (await inTurn(jobs, j => search(cfg.origin, dest, j.bag, { ...j.w, ...stay(...nights), ...j.direct }))).flat();
  if (!fares.length) throw new Error('Kiwi returned no fares');

  const place = id => cfg.destinations.find(d => d.id === id);
  const oneWay = async (a, b, bag, date) => cheapest(await search(a, b, bag, { departureDate: kiwiDate(date) }));

  async function priceTrip(trip, bag) {
    const s = trip.stops, first = place(s[0].place), last = s.at(-1);
    const loop = last.place === s[0].place;
    const total = s.reduce((sum, x) => sum + x.nights, 0);
    const starts = (await inTurn(weeks, w => search(cfg.origin, first, bag, { ...w, ...(loop && stay(total, total)) }))).flat();
    // shortcut: only the cheapest long-haul dates are combined with the other legs, raise TRIP_STARTS to widen it.
    const tried = await inTurn(perDay(starts).sort((a, b) => a.price - b.price).slice(0, TRIP_STARTS), async start => {
      const tickets = [start];
      let at = start.out.arr;
      for (let i = 1; i < s.length + (loop ? 0 : 1); i++) {
        const t = await oneWay(place(s[i - 1].place), s[i] ? place(s[i].place) : cfg.origin, bag, addDays(at, s[i - 1].nights));
        if (!t) return null;
        tickets.push(t);
        at = t.out.arr;
      }
      // shortcut: a loop trip whose inner legs land a day later is skipped, search more nights if one is ever configured.
      return !loop || nightsBetween(at, start.back.dep) === last.nights ? { bag, tickets } : null;
    });
    const best = tried.filter(Boolean).sort((a, b) => tripTotal(a) - tripTotal(b))[0];
    if (!best) return null;
    const home = best.tickets[0].back ?? best.tickets.at(-1).out;
    const same = await search(cfg.origin, dest, bag, { departureDate: kiwiDate(day(best.tickets[0].out.dep)), returnDate: kiwiDate(day(home.dep)) });
    return { ...best, single: cheapest(same) };
  }
  const trips = [];
  for (const t of dest.trips ?? []) {
    const options = [];
    for (const bag of [0, 1]) options.push(await priceTrip(t, bag));
    trips.push({ id: t.id, stops: t.stops, options: options.filter(Boolean) });
  }

  const kept = compact(fares);
  // As old as the oldest answer used, so reused answers never look newer than they are.
  const checkedAt = kiwi.checkedAt();
  const data = { destination: dest.id, checkedAt, currency: cfg.currency, window: { from, to }, nights, nonstop, airlines, fares: kept, trips };
  save(`.raw/${dest.id}.json`, JSON.stringify(kiwi.raw));
  save(`data/${dest.id}.json`, JSON.stringify(data).replace(/\{"price"/g, '\n$&') + '\n');
  try { addHistory(dest.id, checkedAt, kept); } catch (e) {
    console.error(`${dest.id}: fares saved, but not added to the history. Run the same command again within 12 hours to add them. ${e.message}`);
    process.exitCode = 1;
  }
  if (skipped.length) console.log(`${dest.id}: left out ${skipped.length} answers that use an airport not in destinations.json: ${[...new Set(skipped)].join(', ')}`);
  const low = bag => cheapest(kept.filter(f => f.bag === bag));
  const show = f => f ? `${cfg.currency} ${f.price} on ${day(f.out.dep)}` : 'none';
  console.log(`${dest.id}: ${kiwi.raw.length} searches (${kiwi.reused()} from the cache), ${kept.length} fares, non-stop ${nonstop ? 'yes' : 'no'}, cheapest ${show(low(0))}, with bag ${show(low(1))}`);
  return { searches: kiwi.raw.length, reused: kiwi.reused() };
}

// One row per saved fare. A run that only reused cached answers has the same checkedAt, and is not a new snapshot.
function addHistory(id, checkedAt, fares) {
  const url = new URL(`data/history/${id}.csv`, ROOT);
  if (!existsSync(url)) save(`data/history/${id}.csv`, 'checkedAt,departure,bag,nonstop,price\n');
  if (readFileSync(url, 'utf8').includes(`\n${checkedAt},`)) return;
  appendFileSync(url, fares.map(f => `${checkedAt},${day(f.out.dep)},${f.bag},${+isNonstop(f)},${f.price}\n`).join(''));
}

function save(path, text) {
  const url = new URL(path, ROOT), tmp = new URL(path + '.tmp', ROOT);
  mkdirSync(new URL('./', url), { recursive: true });
  writeFileSync(tmp, text);
  renameSync(tmp, url);
}

async function main() {
  const args = process.argv.slice(2), fresh = args.includes('--fresh'), [want, ...extra] = args.filter(a => a !== '--fresh');
  const chosen = extra.length ? [] : cfg.destinations.filter(d => want === 'all' ? d.enabled !== false : d.id === want);
  if (!chosen.length) {
    console.error(`Usage: node fetch-fares.mjs <id | all> [--fresh]\nIds: ${cfg.destinations.map(d => d.id).join(', ')}`);
    process.exitCode = 1;
  }
  for (const d of chosen) {
    try { await fetchDestination(d, makeKiwi({ fresh })); } catch (e) {
      console.error(`${d.id}: FAILED, previous data kept. Run it again, without --fresh, to carry on from here. ${e.message}`);
      process.exitCode = 1;
    }
  }
}
// Only when run as a command, so the tests can import this file.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
