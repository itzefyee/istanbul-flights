// Pure logic shared by the page, fetch-fares.mjs and test.mjs. No DOM, no network.

const list = v => Array.isArray(v) ? v : [];
const isNights = v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isInteger(n) && n > 0) && v[0] <= v[1];
export const FEATURES = ['priceTimeline', 'monthlyBest', 'itineraries', 'comparison', 'photos', 'bagWarning', 'splitTicketRisk', 'dealScore'];
const isDays = v => Number.isInteger(v) && v > 0 && v <= 330;

export function validateConfig(cfg) {
  const bad = [];
  const need = (ok, msg) => { if (!ok) bad.push(msg); };
  const place = (p, name) => {
    need(typeof p?.city === 'string' && p.city, `${name}: city is missing`);
    need(list(p?.airports).length && list(p?.airports).every(a => /^[A-Z]{3}$/.test(a)), `${name}: airports must be 3-letter codes`);
    need(/^[a-z0-9-]+$/.test(p?.kiwiPlace), `${name}: kiwiPlace must look like "istanbul-turkey"`);
  };
  place(cfg?.origin, 'origin');
  try { new Intl.DateTimeFormat('en', { timeZone: cfg.origin.timeZone || 'missing' }); } catch { bad.push('origin: timeZone is not valid'); }
  need(/^[A-Z]{3}$/.test(cfg?.currency), 'currency must be a 3-letter code');
  need(isDays(cfg?.windowDays), 'windowDays must be 1 to 330');
  need(isNights(cfg?.nights), 'nights must be [min, max]');
  for (const [k, v] of Object.entries(cfg?.features ?? {})) {
    need(FEATURES.includes(k), `features: "${k}" is not a feature, use ${FEATURES.join(', ')}`);
    need(typeof v === 'boolean', `features: ${k} must be true or false`);
  }
  const dests = list(cfg?.destinations), ids = dests.map(d => d.id);
  need(dests.length, 'destinations is empty');
  need(!dests.length || dests.some(d => d.enabled !== false), 'at least one destination must be enabled');
  for (const d of dests) {
    const name = `destination "${d.id}"`;
    need(/^[a-z0-9-]+$/.test(d.id), `${name}: id must be lower case letters, digits and hyphens`);
    need(ids.filter(i => i === d.id).length === 1, `${name}: id is used twice`);
    place(d, name);
    need(d.enabled === undefined || typeof d.enabled === 'boolean', `${name}: enabled must be true or false`);
    need(typeof d.country === 'string' && d.country, `${name}: country is missing`);
    need(d.windowDays === undefined || isDays(d.windowDays), `${name}: windowDays must be 1 to 330`);
    need(d.nights === undefined || isNights(d.nights), `${name}: nights must be [min, max]`);
    need(list(d.images).length, `${name}: at least one image is needed`);
    for (const i of list(d.images)) {
      for (const k of ['src', 'alt', 'caption', 'credit', 'license']) need(typeof i[k] === 'string' && i[k], `${name}: image ${k} is missing`);
      for (const k of ['creditUrl', 'licenseUrl']) need(/^https:\/\//.test(i[k]), `${name}: image ${k} must be an https link`);
      need(i.small === undefined || (typeof i.small === 'string' && i.small), `${name}: image small must be a file name`);
      need(i.width > 0 && i.height > 0, `${name}: image width and height are missing`);
    }
    for (const t of list(d.trips)) {
      const stops = list(t.stops);
      need(t.id && t.title, `${name}: a trip needs an id and a title`);
      need(stops.length > 1 && stops.some(s => s.place === d.id), `${name}: trip "${t.id}" needs two or more stops, one of them ${d.id}`);
      for (const s of stops) {
        need(ids.includes(s.place), `${name}: trip "${t.id}" stop "${s.place}" is not a destination id`);
        need(Number.isInteger(s.nights) && s.nights > 0, `${name}: trip "${t.id}" needs 1 or more nights at every stop`);
      }
    }
  }
  if (bad.length) throw new Error('destinations.json is not valid:\n- ' + bad.join('\n- '));
  return cfg;
}

// What visitors get: switched-off destinations are gone, and so is any trip that stops at one.
export function visibleConfig(cfg) {
  const on = cfg.destinations.filter(d => d.enabled !== false), ids = on.map(d => d.id);
  const features = Object.fromEntries(FEATURES.map(f => [f, cfg.features?.[f] !== false]));
  features.comparison &&= on.length > 1;
  return { ...cfg, features, destinations: on.map(d => ({ ...d, trips: list(d.trips).filter(t => t.stops.every(s => ids.includes(s.place))) })) };
}

// The destination id in a link such as "#tokyo". Links are typed and shared by hand, so any text can arrive here.
export function idFromHash(hash) {
  try { return decodeURIComponent(hash.replace(/^#/, '')).trim().toLowerCase(); } catch { return 'not-a-valid-link'; }
}

export const settings = (cfg, dest) => ({ nights: dest.nights ?? cfg.nights, windowDays: dest.windowDays ?? cfg.windowDays });

// Dates are plain "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" local strings, so they compare and slice without time zones.
export const day = s => s.slice(0, 10);
export const addDays = (s, n) => new Date(Date.parse(day(s)) + n * 864e5).toISOString().slice(0, 10);
export const nightsBetween = (a, b) => Math.round((Date.parse(day(b)) - Date.parse(day(a))) / 864e5);
export const localTime = (timeZone, at = new Date()) => at.toLocaleString('sv-SE', { timeZone }).slice(0, 16).replace(' ', 'T');

// Kiwi answers "Something went wrong." with 0 results when it fails, so that must never be read as "no flights".
export function readResult(message, currency) {
  const r = message?.result?.structuredContent;
  if (!r || message.result.isError || r.error || !Array.isArray(r.itineraries))
    throw new Error('Kiwi: ' + (r?.error || message?.error?.message || 'unexpected response'));
  if (r.currency !== currency) throw new Error(`Kiwi: asked for ${currency}, got ${r.currency}`);
  return r.itineraries;
}

function toLeg(leg, from, to, airlines) {
  const segs = list(leg?.segments), first = segs[0], last = segs.at(-1);
  const time = s => /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(s) && !isNaN(Date.parse(s));
  if (!first || !from.includes(first.from) || !to.includes(last.to)) throw new Error(`Kiwi: leg ${first?.from}-${last?.to} is not ${from} to ${to}`);
  if (!time(leg.departureTime) || !time(leg.arrivalTime) || !(leg.durationSeconds > 0)) throw new Error('Kiwi: leg has no valid times');
  return {
    dep: leg.departureTime.slice(0, 16), arr: leg.arrivalTime.slice(0, 16), min: Math.round(leg.durationSeconds / 60),
    flights: segs.map(s => {
      if (!s.carrier || !s.flightNumber) throw new Error('Kiwi: flight has no airline or number');
      airlines[s.carrier] = s.carrierName || s.carrier;
      // Kiwi sometimes repeats the airline code, as in "PCPC7615".
      const number = String(s.flightNumber).startsWith(s.carrier + s.carrier) ? s.flightNumber.slice(s.carrier.length) : s.flightNumber;
      return [s.carrier, number, s.from, s.to];
    }),
  };
}

// Kiwi searches by city, so a few answers use an airport that is not in destinations.json, on either side
// (for example a return that lands at SZB instead of KUL). Those are other trips: leave them out and say which.
export function splitByRoute(itineraries, from, to) {
  const ends = leg => [leg?.segments?.[0]?.from, leg?.segments?.at(-1)?.to];
  const fits = (leg, a, b) => { const [x, y] = ends(leg); return a.includes(x) && b.includes(y); };
  const onRoute = [], offRoute = [];
  for (const it of itineraries) {
    if (fits(it.outbound, from, to) && (!it.inbound || fits(it.inbound, to, from))) onRoute.push(it);
    else offRoute.push([it.outbound, it.inbound].filter(Boolean).map(l => ends(l).join('-')).join(' / '));
  }
  return { onRoute, offRoute };
}

// bag is what was asked for (0 or 1 checked bags). included is what Kiwi says the price covers.
export function toFare(it, { bag, from, to, airlines }) {
  if (!Number.isFinite(it?.price) || it.price <= 0) throw new Error('Kiwi: fare has no valid price');
  const b = it.baggage;
  if (!b || !(b.checkedBag >= bag)) throw new Error('Kiwi: fare does not include the bag asked for');
  return {
    price: Math.round(it.price), bag, included: [b.personalItem, b.cabinBag, b.checkedBag],
    out: toLeg(it.outbound, from, to, airlines),
    ...(it.inbound && { back: toLeg(it.inbound, to, from, airlines) }),
  };
}

export const stops = leg => leg.flights.length - 1;
export const isNonstop = f => stops(f.out) === 0 && (!f.back || stops(f.back) === 0);
export const cheapest = fares => fares.reduce((a, b) => (!a || b.price < a.price || (b.price === a.price && b.out.dep < a.out.dep)) ? b : a, null);

export function cheapestBy(fares, keyOf) {
  const groups = new Map();
  for (const f of fares) { const k = keyOf(f); groups.set(k, [...(groups.get(k) || []), f]); }
  return [...groups].sort(([a], [b]) => a < b ? -1 : 1).map(([, g]) => cheapest(g));
}
export const perDay = fares => cheapestBy(fares, f => day(f.out.dep));
export const perMonth = fares => cheapestBy(fares, f => f.out.dep.slice(0, 7));

// The share of these fares that cost more than this one, 0 to 100, rounded down so that it never claims too much.
export const percentile = (fare, fares) => fares.length ? Math.floor(100 * fares.filter(f => f.price > fare.price).length / fares.length) : 0;

// How a fare compares with the other dates in the search window. Pass only fares with the same bag and non-stop choice.
// Null when there are too few dates to compare, or when no date costs more.
// shortcut: compares dates inside one search only, add "against the usual for this month" when a departure month has
// 8 or more snapshots across 8 or more weeks in data/history.
const MIN_DAYS = 14;
export function dealLabel(fare, fares) {
  const days = perDay(fares), share = percentile(fare, days);
  return days.length >= MIN_DAYS && share > 0 ? `Cheaper than ${share}% of the ${days.length} priced dates in this window` : null;
}

// What the page needs: for each day and bag choice, the cheapest fare and the cheapest non-stop fare.
export function compact(fares) {
  const keep = new Set();
  for (const bag of [0, 1]) {
    const some = fares.filter(f => f.bag === bag);
    for (const f of [...perDay(some), ...perDay(some.filter(isNonstop))]) keep.add(f);
  }
  return [...keep].sort((a, b) => a.out.dep < b.out.dep ? -1 : 1);
}

const isTime = s => /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) && !isNaN(Date.parse(s));
const isLeg = l => isTime(l?.dep) && isTime(l.arr) && l.min > 0 && list(l.flights).length > 0 && l.flights.every(f => list(f).length === 4 && f.every(x => typeof x === 'string' && x));
const isFare = f => f?.price > 0 && [0, 1].includes(f.bag) && list(f.included).length === 3 && isLeg(f.out) && (f.back === undefined || isLeg(f.back));

export function validateData(data, dest, currency) {
  if (data?.destination !== dest.id || data.currency !== currency || isNaN(Date.parse(data.checkedAt)) || isNaN(Date.parse(data.window?.from)) || isNaN(Date.parse(data.window?.to))
    || !isNights(data.nights) || typeof data.airlines !== 'object' || !data.airlines
    || !Array.isArray(data.fares) || !data.fares.every(f => isFare(f) && f.back)
    || !Array.isArray(data.trips) || !data.trips.every(t => Array.isArray(t?.options) && t.options.every(o => list(o?.tickets).length && o.tickets.every(isFare) && (!o.single || isFare(o.single)))))
    throw new Error(`Fare data for ${dest.id} is not valid`);
  return data;
}

// Anything that has already left the origin is dropped, so it can never be shown as bookable.
export const upcoming = (data, now) => ({
  ...data,
  fares: data.fares.filter(f => f.out.dep > now),
  trips: data.trips.map(t => ({ ...t, options: t.options.filter(o => o.tickets[0].out.dep > now) })),
});

export const tripTotal = option => option.tickets.reduce((sum, t) => sum + t.price, 0);

// Legs in travel order: a return ticket covers the first and the last leg.
export function tripLegs(option) {
  const [first, ...rest] = option.tickets;
  return [{ leg: first.out, ticket: 1 }, ...rest.map((t, i) => ({ leg: t.out, ticket: i + 2 })), ...(first.back ? [{ leg: first.back, ticket: 1 }] : [])];
}

// For a fare without a checked bag: the cheapest fare that leaves the same day and has one. Null when there is nothing to warn about.
export function bagGap(fare, fares) {
  if (fare.included[2] > 0) return null;
  const same = fares.filter(f => f.included[2] > 0 && day(f.out.dep) === day(fare.out.dep) && (!isNonstop(fare) || isNonstop(f)));
  const bagged = cheapest(same);
  return { bagged, extra: bagged && bagged.price - fare.price };
}

// How easily one late flight breaks a trip on separate tickets, from the time and airports between two tickets.
// Under 6 hours a normal delay is enough. Under 24 hours, or with an airport change, one cancelled flight is enough.
export function splitRisk(option) {
  const legs = tripLegs(option), gaps = [];
  for (let i = 1; i < legs.length; i++) {
    if (legs[i].ticket === legs[i - 1].ticket) continue;
    const a = legs[i - 1].leg, b = legs[i].leg;
    gaps.push({ min: Math.round((Date.parse(b.dep) - Date.parse(a.arr)) / 6e4), change: a.flights.at(-1)[3] !== b.flights[0][2] });
  }
  if (!gaps.length) return null;
  const min = Math.min(...gaps.map(g => g.min)), change = gaps.some(g => g.change);
  return { level: min < 360 ? 'high' : min < 1440 || change ? 'medium' : 'lower', min, change };
}

// The Kiwi page for a route without dates, for when no saved fare can be shown.
export const routeUrl = (from, to) => `https://www.kiwi.com/en/cheap-flights/${from}/${to}/`;

// Kiwi's short booking links die within weeks, so link to a dated search, which keeps working.
export function searchUrl({ from, to, currency, fare }) {
  const q = new URLSearchParams({ currency, sortBy: 'price' });
  let extra = fare.bag ? '&bags=0.1-' : '';
  if (isNonstop(fare)) extra += '&stopNumber=0~true';
  return `https://www.kiwi.com/en/search/results/${from}/${to}/${day(fare.out.dep)}/${fare.back ? day(fare.back.dep) : 'no-return'}/?${q}${extra}`;
}
