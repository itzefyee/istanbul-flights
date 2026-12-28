// Pure logic shared by the page, fetch-fares.mjs and test.mjs. No DOM, no network.

const list = v => Array.isArray(v) ? v : [];
const isNights = v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isInteger(n) && n > 0) && v[0] <= v[1];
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
  const dests = list(cfg?.destinations), ids = dests.map(d => d.id);
  need(dests.length, 'destinations is empty');
  for (const d of dests) {
    const name = `destination "${d.id}"`;
    need(/^[a-z0-9-]+$/.test(d.id), `${name}: id must be lower case letters, digits and hyphens`);
    need(ids.filter(i => i === d.id).length === 1, `${name}: id is used twice`);
    place(d, name);
    need(typeof d.country === 'string' && d.country, `${name}: country is missing`);
    need(d.windowDays === undefined || isDays(d.windowDays), `${name}: windowDays must be 1 to 330`);
    need(d.nights === undefined || isNights(d.nights), `${name}: nights must be [min, max]`);
    need(list(d.images).length, `${name}: at least one image is needed`);
    for (const i of list(d.images)) {
      for (const k of ['src', 'alt', 'caption', 'credit', 'license']) need(typeof i[k] === 'string' && i[k], `${name}: image ${k} is missing`);
      for (const k of ['creditUrl', 'licenseUrl']) need(/^https:\/\//.test(i[k]), `${name}: image ${k} must be an https link`);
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

// What the page needs: for each day and bag choice, the cheapest fare and the cheapest non-stop fare.
export function compact(fares) {
  const keep = new Set();
  for (const bag of [0, 1]) {
    const some = fares.filter(f => f.bag === bag);
    for (const f of [...perDay(some), ...perDay(some.filter(isNonstop))]) keep.add(f);
  }
  return [...keep].sort((a, b) => a.out.dep < b.out.dep ? -1 : 1);
}

export function validateData(data, dest, currency) {
  if (data?.destination !== dest.id || data.currency !== currency || isNaN(Date.parse(data.checkedAt)) || !data.window?.from || !data.window?.to
    || !Array.isArray(data.fares) || !data.fares.every(f => f.price > 0 && f.out?.dep && f.back?.dep) || !Array.isArray(data.trips))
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

// Kiwi's short booking links die within weeks, so link to a dated search, which keeps working.
export function searchUrl({ from, to, currency, fare }) {
  const q = new URLSearchParams({ currency, sortBy: 'price' });
  let extra = fare.bag ? '&bags=0.1-' : '';
  if (isNonstop(fare)) extra += '&stopNumber=0~true';
  return `https://www.kiwi.com/en/search/results/${from}/${to}/${day(fare.out.dep)}/${fare.back ? day(fare.back.dep) : 'no-return'}/?${q}${extra}`;
}
