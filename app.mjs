import {
  addDays, bagGap, cheapest, day, dealLabel, idFromHash, isNonstop, localTime, nightsBetween, perDay, perMonth, routeUrl, searchUrl, settings, splitRisk, stops, tripLegs, tripTotal, upcoming,
  validateConfig, validateData, visibleConfig,
} from './fares.mjs';

const $ = id => document.getElementById(id);
const STALE_DAYS = 14, TIMEOUT_MS = 15000;
let cfg, current = null, index = 0, selected = null, showing = 0;
const loads = new Map();
const wide = matchMedia('(min-width:44rem)');

// Every string goes in as text, so fetched data can never become HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return el;
}
const link = (href, ...kids) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...kids);

const num = n => n.toLocaleString('en-US');
const money = n => `${cfg.currency}\u00a0${num(n)}`;
const date = (s, opts) => new Date(day(s)).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const shortDate = s => date(s, { weekday: 'short', day: 'numeric', month: 'short' });
const longDate = s => date(s, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const plainDate = s => date(s, { day: 'numeric', month: 'short', year: 'numeric' });
const monthName = (s, month = 'long') => date(s + '-01', { month, year: 'numeric' });
const time = s => s.slice(11, 16);
const hours = min => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const range = ([a, b]) => a === b ? plural(a, 'night') : `${a}-${b} nights`;
const checkedOn = data => 'Checked on ' + plainDate(localTime(cfg.origin.timeZone, new Date(data.checkedAt)));
const now = () => localTime(cfg.origin.timeZone);
const find = id => cfg.destinations.find(d => d.id === id);
const airlineNames = (legs, data) => [...new Set(legs.flatMap(l => l.flights.map(f => data.airlines[f[0]] || f[0])))].join(', ');
// Kiwi sells mixed-airline returns as one booking, which does not prove that they are one airline ticket.
const mixed = f => new Set([...f.out.flights, ...f.back.flights].map(x => x[0])).size > 1 && 'Different airlines, which may issue separate tickets';
const via = leg => leg.flights.slice(1).map(f => f[2]).join(', ');
const stopText = leg => stops(leg) ? `${plural(stops(leg), 'stop')} via ${via(leg)}` : 'non-stop';
const count = leg => stops(leg) ? plural(stops(leg), 'stop') : 'non-stop';
const landed = leg => { const n = nightsBetween(leg.dep, leg.arr); return time(leg.arr) + (n ? ` (+${n})` : ''); };
const legText = leg => `${leg.flights[0][2]} ${time(leg.dep)} → ${leg.flights.at(-1)[3]} ${landed(leg)}`;
const numbers = leg => leg.flights.map(f => f[1]).join(' + ');
function bagText([personal, cabin, checked]) {
  const has = [checked && plural(checked, 'checked bag'), cabin && 'cabin bag', personal && 'personal item'].filter(Boolean);
  return has.length ? has.join(' + ') : 'no bags listed';
}

const on = feature => cfg.features[feature];
const button = (label, onclick) => h('button', { type: 'button', class: 'ghost', onclick }, label);

/* loading */
async function getJson(path) {
  const r = await fetch(path, { cache: 'no-cache', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { missing: r.status === 404 });
  return r.json();
}
// Says what went wrong in words a visitor can act on.
const reason = e => navigator.onLine === false ? 'You are offline. This page tries again when the connection is back.'
  : e.name === 'TimeoutError' ? 'The site took too long to answer.'
  : e.name === 'TypeError' ? 'The connection failed.'
  : /^HTTP/.test(e.message) ? `The site answered with an error (${e.message}).`
  : 'The saved file is damaged, so nothing from it is shown.';

function load(dest) {
  if (!loads.has(dest.id)) loads.set(dest.id, getJson(`data/${dest.id}.json`).then(d => ({ state: 'ok', data: validateData(d, dest, cfg.currency) }))
    .catch(e => { console.warn(`${dest.id}: ${e.message}`); return e.missing ? { state: 'none' } : { state: 'failed', why: reason(e) }; }));
  return loads.get(dest.id);
}
// Loads only what failed, and leaves a working page and its chosen date alone.
async function retry() {
  const dropped = await Promise.all([...loads].map(async ([id, l]) => (await l).state !== 'ok' && loads.delete(id)));
  if (dropped.some(Boolean)) await (current ? renderCompare() : show()).catch(broken);
}

/* choices */
const bag = () => $('bag').checked ? 1 : 0;
const chosenFares = () => current.data.fares.filter(f => f.bag === bag() && (!$('nonstop').checked || isNonstop(f)));
const fareLink = (dest, fare, label, cls) => {
  const a = link(searchUrl({ from: cfg.origin.kiwiPlace, to: dest.kiwiPlace, currency: cfg.currency, fare }), label);
  if (cls) a.className = cls;
  return a;
};
const row = (title, sub, price, action) => h('li', { class: 'fr' },
  h('div', { class: 'fr-d' }, h('strong', {}, title), [sub].flat().filter(Boolean).map(s => h('span', {}, s))), h('div', { class: 'fr-p' }, price), action || h('span'));
const check = (dest, fare, hint) => fareLink(dest, fare, h('span', {}, 'Check', h('span', { class: 'sr-only' }, ` ${hint} on Kiwi.com`)), 'fr-l');

/* date picker */
function months() {
  const { from, to } = current.data.window, out = [];
  const start = now() > from ? now() : from;
  for (let m = start.slice(0, 7); m <= to.slice(0, 7); m = addDays(m + '-28', 5).slice(0, 7)) out.push(m);
  return out;
}

function renderPicker() {
  const { data } = current, all = months(), per = Math.min(wide.matches ? 2 : 1, all.length);
  const best = new Map(perDay(chosenFares()).map(f => [day(f.out.dep), f]));
  const prices = [...best.values()].map(f => f.price).sort((a, b) => a - b);
  const min = prices[0], lo = prices[Math.floor(prices.length / 3)], hi = prices[Math.floor(prices.length * 2 / 3)];
  const tier = p => p <= lo ? 'low' : p >= hi ? 'high' : 'mid';
  if (selected && !best.has(selected)) selected = null;
  if (!selected && best.size) { selected = day(cheapest([...best.values()]).out.dep); index = all.indexOf(selected.slice(0, 7)); }
  index = Math.max(0, Math.min(index, all.length - per));
  const shown = all.slice(index, index + per);

  $('months').className = 'months' + (per === 2 ? ' two' : '');
  $('months').replaceChildren(...shown.map(m => {
    const low = cheapest([...best.values()].filter(f => f.out.dep.startsWith(m)));
    const first = (new Date(m + '-01').getUTCDay() + 6) % 7;
    const cells = [];
    for (let d = m + '-01'; d.startsWith(m); d = addDays(d, 1)) {
      const f = best.get(d), n = h('span', { class: 'n' }, String(+d.slice(8)));
      const inWindow = d >= day(now()) && d >= data.window.from && d <= data.window.to;
      if (f) cells.push(h('button', {
        type: 'button', class: `day ${tier(f.price)}${f.price === min ? ' best' : ''}`, 'data-d': d, 'aria-pressed': String(d === selected),
        'aria-label': `${longDate(d)}, ${money(f.price)}, ${airlineNames([f.out, f.back], data)}, return ${shortDate(f.back.dep)}`,
        onclick: () => pick(d),
      }, n, h('span', { class: 'pr' }, num(f.price))));
      else cells.push(h('button', { type: 'button', disabled: true, class: inWindow ? 'day na' : 'day out', 'aria-label': `${longDate(d)}, ${inWindow ? 'no fare found' : 'outside the search window'}` },
        n, h('span', { class: 'pr' }, inWindow ? '-' : '\u00a0')));
    }
    return h('div', { class: 'month' }, h('h3', {}, monthName(m), low && h('small', {}, `from ${num(low.price)}`)),
      h('div', { class: 'grid' }, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(w => h('div', { class: 'dow' }, w)), Array.from({ length: first }, () => h('div')), cells));
  }));
  $('range').textContent = shown.map(m => monthName(m, 'short')).join(' - ');
  $('prev').disabled = index === 0;
  $('next').disabled = index >= all.length - per;
  $('jump').disabled = !best.size;
  if (on('priceTimeline')) renderSky(best, tier, prices);
  renderFare(best.get(selected), { min, lo, hi }, [...best.values()]);
}

// The whole search window as one row of bars. The slider on top moves the selected date.
function renderSky(best, tier, prices) {
  const { from, to } = current.data.window, bars = $('sky-bars'), days = nightsBetween(from, to) + 1, top = prices.at(-1);
  $('sky').hidden = !best.size;
  if (bars.childElementCount !== days) {
    bars.replaceChildren(...Array.from({ length: days }, () => h('i')));
    const starts = [0, ...Array.from({ length: days }, (_, i) => i).filter(i => i && addDays(from, i).endsWith('-01'))];
    // A month with only a few days in the window has no room for its name.
    $('sky-months').replaceChildren(...starts.map((s, i) => { const n = (starts[i + 1] ?? days) - s; return h('span', { style: `flex:${n}` }, n > 9 ? date(addDays(from, s), { month: 'short' }) : ''); }));
  }
  [...bars.children].forEach((b, i) => {
    const f = best.get(addDays(from, i));
    b.className = !f ? 'na' : day(f.out.dep) === selected ? 'now' : tier(f.price);
    b.style.setProperty('--h', f ? f.price / top : 0);
  });
  $('sky-range').textContent = best.size ? `${num(prices[0])} lowest, ${num(top)} highest` : '';
  if (!best.size) return;
  const f = best.get(selected), at = nightsBetween(from, selected), input = $('sky-input');
  input.max = days - 1;
  input.value = at;
  input.setAttribute('aria-valuetext', `${longDate(selected)}, ${money(f.price)}`);
  $('sky-now').textContent = `${shortDate(selected)} · ${money(f.price)}`;
}

// Not every day has a fare, so move on to the next one in the direction of travel.
function slide() {
  const { from } = current.data.window, to = +$('sky-input').value, at = nightsBetween(from, selected);
  const days = [...new Set(chosenFares().map(f => nightsBetween(from, f.out.dep)))].sort((a, b) => a - b);
  pick(addDays(from, to >= at ? days.find(d => d >= to) ?? days.at(-1) : days.findLast(d => d <= to) ?? days[0]), false);
}

function bagWarning(f) {
  const gap = on('bagWarning') && bagGap(f, current.data.fares);
  if (!gap) return null;
  const { bagged, extra } = gap;
  const text = !bagged ? 'No fare with a checked bag was found for this date.'
    : extra > 0 ? `With a checked bag, the lowest fare this day is ${money(bagged.price)}. That is ${money(extra)} more.`
    : `A fare with a checked bag costs ${extra ? `${money(-extra)} less` : 'the same'} this day: ${money(bagged.price)}.`;
  return h('div', { class: 'bag-warn' }, h('strong', {}, 'No checked bag in this price. '), text, bagged && button('Show fares with a bag', () => { $('bag').checked = true; renderChoices(); $('bag').focus(); }));
}

function renderFare(f, { min, lo, hi }, fares) {
  const { data, dest } = current;
  if (!f) return $('fare').replaceChildren(h('h3', {}, 'No fare matches'), h('p', { class: 'empty' }, `No saved fare to ${dest.city} fits these choices.`),
    button('Show all fares', () => { $('nonstop').checked = false; if (!chosenFares().length) $('bag').checked = !$('bag').checked; renderChoices(); }));
  // "Most" has to be more than half: with many equal prices, the cheapest third alone does not promise that.
  const most = test => fares.filter(test).length > fares.length / 2;
  const verdict = f.price === min ? 'Lowest fare for these choices' : f.price <= lo && most(x => x.price > f.price) ? 'Cheaper than most dates'
    : f.price >= hi && most(x => x.price < f.price) ? 'Higher than most dates' : 'Typical for this window';
  const line = (k, v, sub) => h('div', {}, h('dt', {}, k), h('dd', {}, v, [sub].flat().filter(Boolean).map(s => h('span', {}, s))));
  $('fare').replaceChildren(...[
    h('h3', {}, 'Your fare'),
    h('div', {}, h('div', { class: 'big' }, h('small', {}, cfg.currency), num(f.price)), h('div', { class: 'verdict-line' }, verdict),
      on('dealScore') && h('div', { class: 'deal' }, dealLabel(f, fares))),
    h('dl', {},
      line('Out', longDate(f.out.dep), [legText(f.out), `${numbers(f.out)} · ${stopText(f.out)} · ${hours(f.out.min)}`]),
      line('Back', longDate(f.back.dep), [legText(f.back), `${numbers(f.back)} · ${stopText(f.back)} · ${hours(f.back.min)}`]),
      line('Stay', plural(nightsBetween(f.out.arr, f.back.dep), 'night'), [airlineNames([f.out, f.back], data), mixed(f)]),
      line('Bags', bagText(f.included), f.included[2] ? 'Checked bag is in this price' : on('bagWarning') ? '' : 'A checked bag costs extra')),
    bagWarning(f),
    fareLink(dest, f, 'Check on Kiwi.com', 'btn'),
    h('p', { class: 'note' }, `${checkedOn(data)}. The link opens a live search for these dates, so the price may differ.`)].filter(Boolean));
}

function pick(d, focus = true) {
  selected = d;
  const all = months(), at = all.indexOf(d.slice(0, 7)), per = wide.matches ? 2 : 1;
  if (at < index || at > index + per - 1) index = at;
  renderPicker();
  if (focus) $('months').querySelector(`[data-d="${d}"]`)?.focus({ preventScroll: true });
}

/* lists */
function renderMonths() {
  if (!on('monthlyBest')) return;
  const { data, dest } = current, best = perMonth(chosenFares());
  $('cheap-note').textContent = `One best fare per month, ${bag() ? 'with one checked bag' : 'no checked bag asked for'}. ${checkedOn(data)}.`;
  $('cheap-list').replaceChildren(...best.map(f => row(
    `${shortDate(f.out.dep)} → ${shortDate(f.back.dep)}`,
    [`${plural(nightsBetween(f.out.arr, f.back.dep), 'night')} · ${airlineNames([f.out, f.back], data)}`, `Out ${stopText(f.out)}, back ${stopText(f.back)} · ${bagText(f.included)}`],
    num(f.price), check(dest, f, shortDate(f.out.dep)))));
  if (!best.length) $('cheap-list').append(h('li', { class: 'none' }, 'No fare matches these choices.'));
}

// One timeline for any trip: a return fare is a trip with one stop.
function timeline(stopsList, legs, data) {
  const items = [];
  legs.forEach(({ leg, ticket }, i) => {
    items.push(h('li', { class: 'leg' }, h('strong', {}, `${shortDate(leg.dep)} · ${legText(leg)}`),
      h('span', {}, `${airlineNames([leg], data)} ${numbers(leg)} · ${stopText(leg)} · ${hours(leg.min)}${ticket ? ` · ticket ${ticket}` : ''}`)));
    if (!stopsList[i]) return;
    const arrive = leg.flights.at(-1)[3], leave = legs[i + 1].leg.flights[0][2];
    items.push(h('li', { class: 'stay' }, h('strong', {}, `${stopsList[i].city}, ${plural(stopsList[i].nights, 'night')}`),
      arrive !== leave && h('span', { class: 'warn' }, `You land at ${arrive} but leave from ${leave}. Allow time to change airport.`)));
  });
  return h('ol', { class: 'line' }, items);
}

const RISK = { high: 'High risk', medium: 'Medium risk', lower: 'Lower risk' };
function riskBadge(option) {
  const r = on('splitTicketRisk') && splitRisk(option);
  return r && h('p', { class: `badge ${r.level}` }, h('strong', {}, RISK[r.level]), `Shortest gap between two tickets is ${hours(r.min)}, ${r.change ? 'with a change of airport' : 'at the same airport'}.`);
}

function renderTrips() {
  if (!on('itineraries')) return;
  const { data, dest } = current, b = bag(), best = cheapest(data.fares.filter(f => f.bag === b));
  const bagNote = b ? 'with one checked bag on every flight' : 'with no checked bag asked for';
  $('trips-note').textContent = `Every stop and flight in order, ${bagNote}. ${checkedOn(data)}.`;
  const card = (title, price, sub, ...rest) => h('article', { class: 'trip' }, h('div', { class: 'trip-h' }, h('h3', {}, title), price && h('div', { class: 'fr-p' }, h('small', {}, cfg.currency), num(price))), sub && h('p', { class: 'fine' }, sub), rest.filter(Boolean));
  const cards = [];
  if (best) cards.push(card('Cheapest single booking', best.price, `One Kiwi.com booking, ${bagText(best.included)}.${mixed(best) ? ` ${mixed(best)}.` : ''}`,
    timeline([{ city: dest.city, nights: nightsBetween(best.out.arr, best.back.dep) }], [{ leg: best.out }, { leg: best.back }], data),
    fareLink(dest, best, 'Check on Kiwi.com', 'more-link')));

  for (const t of dest.trips ?? []) {
    const saved = data.trips.find(x => x.id === t.id && JSON.stringify(x.stops) === JSON.stringify(t.stops));
    const o = saved?.options.find(x => x.bag === b);
    if (!o) { cards.push(card(t.title, null, 'No current price for this trip. At least one flight could not be priced, or the saved dates have passed.')); continue; }
    const total = tripTotal(o), legs = tripLegs(o);
    const versus = (label, price) => {
      const diff = price - total;
      return h('li', {}, `${label}: ${money(price)}. `, h('strong', {}, diff > 0 ? `Separate tickets save ${money(diff)}.` : diff < 0 ? `Separate tickets cost ${money(-diff)} more.` : 'Same price.'));
    };
    const ends = [cfg.origin, ...t.stops.map(s => find(s.place)), cfg.origin];
    cards.push(card(t.title, total, `Total of ${plural(o.tickets.length, 'separate ticket')}, ${bagNote}.`, riskBadge(o),
      timeline(t.stops.map(s => ({ city: find(s.place).city, nights: s.nights })), legs, data),
      h('ul', { class: 'flist' }, o.tickets.map((f, i) => row(`Ticket ${i + 1}: ${ends[i].city} ${f.back ? '↔' : '→'} ${ends[i + 1].city}`, `${airlineNames([f.out, f.back].filter(Boolean), data)} · ${bagText(f.included)}`, num(f.price),
        h('a', { class: 'fr-l', target: '_blank', rel: 'noopener noreferrer', href: searchUrl({ from: ends[i].kiwiPlace, to: ends[i + 1].kiwiPlace, currency: cfg.currency, fare: f }) }, 'Check', h('span', { class: 'sr-only' }, ` ticket ${i + 1} on Kiwi.com`))))),
      h('ul', { class: 'versus' },
        o.single ? versus('Single booking on the same dates', o.single.price) : h('li', {}, 'No single booking was found for the same dates.'),
        best && versus(`Cheapest single booking on any date (${shortDate(best.out.dep)})`, best.price)),
      h('p', { class: 'risk' }, h('strong', {}, 'Separate tickets carry a risk. '), 'If one flight is late or cancelled, the next airline does not have to rebook or refund you. You may need to collect your bags, check them in again and pass immigration between tickets.')));
  }
  if (!cards.length) cards.push(h('p', { class: 'none' }, `No saved fare to ${dest.city} fits this bag choice.`));
  $('trips-list').replaceChildren(...cards);
}

const figure = (i, lazy) => h('figure', { style: `--ratio:${i.width / i.height}` }, h('img', {
  ...(i.small && { srcset: `${i.small} 1080w, ${i.src} ${i.width}w`, sizes: lazy ? '(min-width:44rem) 60vw, 100vw' : '100vw' }),
  src: i.src, width: i.width, height: i.height, alt: i.alt, loading: lazy ? 'lazy' : undefined, fetchpriority: lazy ? undefined : 'high',
  onerror: e => { e.target.closest('figure').hidden = true; }, // no credit line for a photo that is not there
}),
  h('figcaption', {}, `${i.caption} Photo: `, link(i.creditUrl, i.credit), ', ', link(i.licenseUrl, i.license)));

/* comparison */
async function renderCompare() {
  if (!on('comparison')) return;
  if (!$('compare-rows').childElementCount) $('compare-rows').replaceChildren(...cfg.destinations.map(d => h('tr', { class: 'wait' }, h('th', { scope: 'row' }, d.city), h('td', { colspan: 6 }, 'Loading fares.'))));
  const rows = await Promise.all(cfg.destinations.map(async d => {
    const l = await load(d);
    if (l.state !== 'ok') return { d, why: l.state === 'none' ? 'No fares saved yet.' : 'Fares could not be loaded.', again: l.state === 'failed' };
    const data = upcoming(l.data, now()), of = b => cheapest(data.fares.filter(f => f.bag === b));
    const direct = cheapest(data.fares.filter(f => f.bag === 1 && isNonstop(f)));
    return data.fares.length ? { d, data, plain: of(0), bagged: of(1), direct } : { d, why: 'Every saved fare has departed.' };
  }));
  const rank = r => r.bagged?.price ?? Infinity;
  rows.sort((a, b) => rank(a) === rank(b) ? 0 : rank(a) - rank(b));
  const cell = (label, main, ...subs) => h('td', { 'data-label': label }, main, subs.filter(Boolean).map(s => h('span', { class: 'sub' }, s)));
  const price = (label, f) => f ? h('td', { 'data-label': label }, h('span', { class: 'cp' }, num(f.price)), h('span', { class: 'sub' }, shortDate(f.out.dep)), h('span', { class: 'sub' }, bagText(f.included))) : cell(label, 'No fare found');
  $('compare-rows').replaceChildren(...rows.map(({ d, why, again, data, plain, bagged: f, direct }) => {
    const name = h('th', { scope: 'row' }, h('a', { href: '#' + d.id, 'aria-current': $('pick').value === d.id ? 'true' : undefined }, d.city), h('span', { class: 'sub' }, `${d.country}, ${range(data?.nights ?? settings(cfg, d).nights)}`));
    if (why) return h('tr', {}, name, h('td', { colspan: 6 }, why, again && button('Try again', retry)));
    return h('tr', {}, name, price('No bag asked for', plain), price('With checked bag', f),
      f ? cell('Stops', `Out: ${count(f.out)}`, `Back: ${count(f.back)}`, direct ? `Non-stop from ${num(direct.price)}` : 'No non-stop found') : cell('Stops', '-'),
      f ? cell('Travel time', `Out: ${hours(f.out.min)}`, `Back: ${hours(f.back.min)}`) : cell('Travel time', '-'),
      cell('Cheapest month', f ? monthName(f.out.dep.slice(0, 7), 'short') : '-'),
      cell('Checked on', plainDate(localTime(cfg.origin.timeZone, new Date(data.checkedAt)))));
  }));
}

/* page */
function notice(...kids) {
  $('notice').replaceChildren(...kids);
  $('notice').hidden = !kids.length;
}

function renderChoices() { renderPicker(); renderMonths(); renderTrips(); }

// Shown only while the page really waits for a file. Saved fares are reused, so a second visit has no wait.
function renderSkeleton() {
  const bone = cls => h('span', { class: 'bone ' + cls });
  $('months').className = 'months' + (wide.matches ? ' two' : '');
  $('months').replaceChildren(...Array.from({ length: wide.matches ? 2 : 1 }, () => h('div', { class: 'month' }, bone('title'), h('div', { class: 'grid' }, Array.from({ length: 35 }, () => bone('cell'))))));
  $('fare').replaceChildren(bone('title'), bone('price'), ...Array.from({ length: 4 }, () => bone('row')));
  $('cheap-list').replaceChildren(...Array.from({ length: 5 }, () => h('li', { class: 'fr' }, bone('row'))));
  $('trips-list').replaceChildren(h('div', { class: 'trip' }, bone('title'), bone('row'), bone('row')));
  for (const id of ['range', 'cheap-note', 'trips-note']) $(id).textContent = '';
  $('sky').hidden = true;
}
function waiting(yes) {
  $('fares').inert = yes;
  $('fares').setAttribute('aria-busy', String(yes));
}

const elsewhere = not => h('ul', { class: 'others' }, cfg.destinations.filter(d => d !== not).map(d => h('li', {}, h('a', { href: '#' + d.id }, `${d.city}, ${d.country}`))));
const live = dest => h('p', {}, link(routeUrl(cfg.origin.kiwiPlace, dest.kiwiPlace), `See ${cfg.origin.city} to ${dest.city} on Kiwi.com`));

async function show() {
  const id = idFromHash(location.hash);
  const dest = id ? find(id) : cfg.destinations[0];
  const turn = ++showing;
  current = null; selected = null; index = 0;
  $('fares').hidden = true;
  $('hero').hidden = $('params').hidden = !dest;
  $('pick').value = dest?.id ?? '';
  $('from').textContent = cfg.origin.airports[0];
  $('checked').textContent = '';
  if (!dest) {
    document.title = 'Destination not found - fares from ' + cfg.origin.city;
    $('city').textContent = 'nowhere yet';
    $('lede').textContent = 'That destination is not on this site. The link may be mistyped, or the destination may have been taken off.';
    $('photos').replaceChildren();
    notice(h('p', {}, h('strong', {}, 'Go to a destination that is here:')), elsewhere());
    return renderCompare();
  }
  document.title = `${cfg.origin.city} to ${dest.city} - return fares in ${cfg.currency}`;
  $('city').textContent = dest.city;
  $('hero').hidden = !on('photos');
  if (on('photos')) {
    if ($('hero').dataset.id !== dest.id) $('hero').replaceChildren(figure(dest.images[0]));
    $('hero').dataset.id = dest.id;
    $('photos').replaceChildren(...dest.images.slice(1).map(i => figure(i, true)));
  }
  $('lede').textContent = 'Loading fares.';
  notice();
  const param = (k, v, cls) => h('div', { class: cls }, h('dt', {}, k), h('dd', {}, v));
  const params = data => $('params').replaceChildren(param('Route', `${cfg.origin.airports.join(' / ')} ↔ ${dest.airports.join(' / ')}`), param('Stay', range(data?.nights ?? settings(cfg, dest).nights)),
    param('Depart between', data ? `${plainDate(data.window.from)} to ${plainDate(data.window.to)}` : '-', 'wide-p'), param('Trip', 'Return, economy'), param('Source', 'Kiwi.com'));
  params();
  renderSkeleton();
  waiting(true);
  $('fares').hidden = false;

  const compared = renderCompare();
  const loaded = await load(dest);
  if (turn !== showing) return; // another destination was chosen while this one loaded
  waiting(false);
  $('fares').hidden = true;
  const data = loaded.state === 'ok' && upcoming(loaded.data, now());
  if (loaded.state === 'none') {
    $('lede').textContent = `No fares have been saved for ${dest.city} yet.`;
    notice(h('p', {}, 'Look at live prices, or choose another destination.'), live(dest), elsewhere(dest));
  } else if (loaded.state === 'failed') {
    $('lede').textContent = `Fares for ${dest.city} could not be loaded.`;
    notice(h('p', {}, loaded.why), button('Try again', retry), live(dest));
  } else if (!data.fares.length) {
    $('lede').textContent = `Every saved fare for ${dest.city} has already departed.`;
    notice(h('p', {}, `${checkedOn(data)}. Look at live prices, or choose another destination.`), live(dest), elsewhere(dest));
  } else {
    current = { dest, data };
    params(data);
    const hasNonstop = data.fares.some(isNonstop);
    $('nonstop').checked = hasNonstop;
    $('nonstop').disabled = !hasNonstop;
    $('nonstop-text').textContent = hasNonstop ? 'Non-stop only' : 'No non-stop flights found';
    const plain = cheapest(data.fares.filter(f => f.bag === 0)), bagged = cheapest(data.fares.filter(f => f.bag === 1));
    const direct = cheapest(data.fares.filter(f => f.bag === 1 && isNonstop(f)));
    $('lede').replaceChildren(...[
      hasNonstop ? 'Non-stop flights exist. ' : 'No non-stop flights were found. ',
      ...(plain ? ['The cheapest return is ', h('strong', {}, money(plain.price)), '. '] : []),
      ...(bagged ? ['With a checked bag it is ', h('strong', {}, money(bagged.price)), direct && direct !== bagged ? `, or ${money(direct.price)} non-stop. ` : '. '] : []),
      'Pick a date below to see the flights.'].filter(Boolean));
    $('checked').textContent = `${checkedOn(data)} · all prices ${cfg.currency}, 1 adult`;
    const age = nightsBetween(data.checkedAt, now());
    if (age > STALE_DAYS) notice(h('p', {}, h('strong', {}, `These fares are ${age} days old. `), 'Use them as a guide and check the live price before you plan around them.'), live(dest));
    $('fares').hidden = false;
    renderChoices();
  }
  if (!current) $('params').querySelector('.wide-p').remove(); // no saved dates to name
  await compared;
}

// The last safety net: whatever breaks, the visitor gets a sentence and a way on, never a page that loads for ever.
function broken(e) {
  console.error(e);
  waiting(false);
  $('fares').hidden = true;
  $('lede').textContent = 'Something went wrong while showing this page.';
  notice(h('p', {}, 'Reload the page to try again.'), button('Reload', () => location.reload()));
}

async function start() {
  $('lede').textContent = 'Loading fares.';
  notice();
  try {
    cfg = visibleConfig(validateConfig(await getJson('destinations.json')));
  } catch (e) {
    console.warn(e.message);
    $('lede').textContent = 'The destination list could not be loaded.';
    $('compare').hidden = true;
    addEventListener('online', start, { once: true });
    return notice(h('p', {}, reason(e)), button('Try again', () => { removeEventListener('online', start); start(); }));
  }
  for (const el of document.querySelectorAll('[data-feature]')) el.hidden = !on(el.dataset.feature);
  $('pick').replaceChildren(h('option', { value: '', disabled: true, hidden: true }, 'Choose'), ...cfg.destinations.map(d => h('option', { value: d.id }, `${d.city}, ${d.country}`)));
  $('pick').disabled = false;
  $('pick').addEventListener('change', () => { location.hash = $('pick').value; });
  $('to-compare').addEventListener('click', () => { $('compare').scrollIntoView(); $('compare-title').focus({ preventScroll: true }); });
  const open = () => show().catch(broken);
  addEventListener('hashchange', () => { scrollTo(0, 0); open(); });
  addEventListener('online', retry);
  for (const id of ['bag', 'nonstop']) $(id).addEventListener('change', renderChoices);
  const step = n => () => { index += n * (wide.matches ? 2 : 1); renderPicker(); };
  $('prev').addEventListener('click', step(-1));
  $('next').addEventListener('click', step(1));
  $('sky-input').addEventListener('input', slide);
  $('jump').addEventListener('click', () => pick(day(cheapest(chosenFares()).out.dep)));
  wide.addEventListener('change', () => current && renderPicker());
  open();
}
start();
