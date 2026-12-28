import {
  addDays, cheapest, day, isNonstop, localTime, nightsBetween, perDay, perMonth, searchUrl, settings, stops, tripLegs, tripTotal, upcoming, validateConfig, validateData,
} from './fares.mjs';

const $ = id => document.getElementById(id);
const STALE_DAYS = 14;
let cfg, current = null, index = 0, selected = null;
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

function load(dest) {
  if (!loads.has(dest.id)) loads.set(dest.id, fetch(`data/${dest.id}.json`, { cache: 'no-cache' }).then(async r => {
    if (r.status === 404) return { state: 'none' };
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { state: 'ok', data: validateData(await r.json(), dest, cfg.currency) };
  }).catch(e => { console.warn(`${dest.id}: ${e.message}`); return { state: 'failed' }; }));
  return loads.get(dest.id);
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
  renderFare(best.get(selected), { min, lo, hi });
}

function renderFare(f, { min, lo, hi }) {
  const { data, dest } = current;
  if (!f) return $('fare').replaceChildren(h('p', { class: 'empty' }, 'No fare matches these choices.'));
  const verdict = f.price === min ? 'Lowest fare in the window' : f.price <= lo ? 'Cheaper than most dates' : f.price >= hi ? 'Higher than most dates' : 'Typical for this window';
  const line = (k, v, sub) => h('div', {}, h('dt', {}, k), h('dd', {}, v, [sub].flat().filter(Boolean).map(s => h('span', {}, s))));
  $('fare').replaceChildren(
    h('h3', {}, 'Your fare'),
    h('div', {}, h('div', { class: 'big' }, h('small', {}, cfg.currency), num(f.price)), h('div', { class: 'verdict-line' }, verdict)),
    h('dl', {},
      line('Out', longDate(f.out.dep), [legText(f.out), `${numbers(f.out)} · ${stopText(f.out)} · ${hours(f.out.min)}`]),
      line('Back', longDate(f.back.dep), [legText(f.back), `${numbers(f.back)} · ${stopText(f.back)} · ${hours(f.back.min)}`]),
      line('Stay', plural(nightsBetween(f.out.arr, f.back.dep), 'night'), [airlineNames([f.out, f.back], data), mixed(f)]),
      line('Bags', bagText(f.included), f.bag ? 'Checked bag is in this price' : f.included[2] ? '' : 'A checked bag costs extra')),
    fareLink(dest, f, h('span', {}, 'Check on Kiwi.com ', h('span', { 'aria-hidden': 'true' }, '→')), 'btn'),
    h('p', { class: 'note' }, `${checkedOn(data)}. The link opens a live search for these dates, so the price may differ.`));
}

function pick(d, all = months()) {
  selected = d;
  const at = all.indexOf(d.slice(0, 7)), per = wide.matches ? 2 : 1;
  if (at < index || at > index + per - 1) index = at;
  renderPicker();
  $('months').querySelector(`[data-d="${d}"]`)?.focus({ preventScroll: true });
}

/* lists */
function renderMonths() {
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

function renderTrips() {
  const { data, dest } = current, b = bag(), best = cheapest(data.fares.filter(f => f.bag === b));
  const bagNote = b ? 'with one checked bag on every flight' : 'with no checked bag asked for';
  $('trips-note').textContent = `Every stop and flight in order, ${bagNote}. ${checkedOn(data)}.`;
  const card = (title, price, sub, ...rest) => h('article', { class: 'trip' }, h('div', { class: 'trip-h' }, h('h3', {}, title), price && h('div', { class: 'fr-p' }, h('small', {}, cfg.currency), num(price))), sub && h('p', { class: 'fine' }, sub), rest);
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
    cards.push(card(t.title, total, `Total of ${plural(o.tickets.length, 'separate ticket')}, ${bagNote}.`,
      timeline(t.stops.map(s => ({ city: find(s.place).city, nights: s.nights })), legs, data),
      h('ul', { class: 'flist' }, o.tickets.map((f, i) => row(`Ticket ${i + 1}: ${ends[i].city} ${f.back ? '↔' : '→'} ${ends[i + 1].city}`, `${airlineNames([f.out, f.back].filter(Boolean), data)} · ${bagText(f.included)}`, num(f.price),
        h('a', { class: 'fr-l', target: '_blank', rel: 'noopener noreferrer', href: searchUrl({ from: ends[i].kiwiPlace, to: ends[i + 1].kiwiPlace, currency: cfg.currency, fare: f }) }, 'Check', h('span', { class: 'sr-only' }, ` ticket ${i + 1} on Kiwi.com`))))),
      h('ul', { class: 'versus' },
        o.single ? versus('Single booking on the same dates', o.single.price) : h('li', {}, 'No single booking was found for the same dates.'),
        best && versus(`Cheapest single booking on any date (${shortDate(best.out.dep)})`, best.price)),
      h('p', { class: 'risk' }, h('strong', {}, 'Separate tickets carry a risk. '), 'If one flight is late or cancelled, the next airline does not have to rebook or refund you. You may need to collect your bags, check them in again and pass immigration between tickets.')));
  }
  if (!dest.trips?.length) cards.push(h('p', { class: 'fine' }, `No multi-stop trip is set up for ${dest.city}.`));
  $('trips-list').replaceChildren(...cards);
}

const figure = (i, lazy) => h('figure', {}, h('img', { src: i.src, width: i.width, height: i.height, alt: i.alt, loading: lazy ? 'lazy' : undefined }),
  h('figcaption', {}, `${i.caption} Photo: `, link(i.creditUrl, i.credit), ', ', link(i.licenseUrl, i.license)));

/* comparison */
async function renderCompare() {
  const rows = await Promise.all(cfg.destinations.map(async d => {
    const l = await load(d);
    if (l.state !== 'ok') return { d, why: l.state === 'none' ? 'No fares fetched yet' : 'Fares could not be loaded' };
    const data = upcoming(l.data, now()), of = b => cheapest(data.fares.filter(f => f.bag === b));
    const direct = cheapest(data.fares.filter(f => f.bag === 1 && isNonstop(f)));
    return data.fares.length ? { d, data, plain: of(0), bagged: of(1), direct } : { d, why: 'All saved fares have departed' };
  }));
  const rank = r => r.bagged?.price ?? Infinity;
  rows.sort((a, b) => rank(a) === rank(b) ? 0 : rank(a) - rank(b));
  const cell = (main, ...subs) => h('td', {}, main, subs.filter(Boolean).map(s => h('span', { class: 'sub' }, s)));
  const price = f => f ? h('td', {}, h('span', { class: 'cp' }, num(f.price)), h('span', { class: 'sub' }, shortDate(f.out.dep)), h('span', { class: 'sub' }, bagText(f.included))) : cell('No fare found');
  $('compare-rows').replaceChildren(...rows.map(({ d, why, data, plain, bagged: f, direct }) => {
    const name = h('th', { scope: 'row' }, h('a', { href: '#' + d.id, 'aria-current': current?.dest === d ? 'true' : undefined }, d.city), h('span', { class: 'sub' }, `${d.country}, ${range(data?.nights ?? settings(cfg, d).nights)}`));
    if (why) return h('tr', {}, name, h('td', { colspan: 6 }, why + '.'));
    return h('tr', {}, name, price(plain), price(f),
      f ? cell(`Out: ${count(f.out)}`, `Back: ${count(f.back)}`, direct ? `Non-stop from ${num(direct.price)}` : 'No non-stop found') : cell('-'),
      f ? cell(`Out: ${hours(f.out.min)}`, `Back: ${hours(f.back.min)}`) : cell('-'),
      cell(f ? monthName(f.out.dep.slice(0, 7), 'short') : '-'),
      cell(plainDate(localTime(cfg.origin.timeZone, new Date(data.checkedAt)))));
  }));
}

/* page */
function notice(...kids) {
  $('notice').replaceChildren(...kids);
  $('notice').hidden = !kids.length;
}

function renderChoices() { renderPicker(); renderMonths(); renderTrips(); }

async function show() {
  const id = decodeURIComponent(location.hash.slice(1));
  const dest = id ? find(id) : cfg.destinations[0];
  current = null; selected = null; index = 0;
  $('fares').hidden = true;
  $('hero').hidden = $('params').hidden = !dest;
  $('pick').value = dest?.id ?? '';
  $('from').textContent = cfg.origin.airports[0];
  $('checked').textContent = '';
  if (!dest) {
    document.title = 'Destination not found - fares from ' + cfg.origin.city;
    $('city').textContent = 'nowhere yet';
    $('lede').textContent = 'That destination is not on this site. Choose one from the list above.';
    $('photos').replaceChildren();
    notice();
    return renderCompare();
  }
  document.title = `${cfg.origin.city} to ${dest.city} - return fares in ${cfg.currency}`;
  $('city').textContent = dest.city;
  $('hero').replaceChildren(figure(dest.images[0]));
  $('photos').replaceChildren(...dest.images.slice(1).map(i => figure(i, true)));
  $('lede').textContent = 'Loading fares.';
  notice();
  const param = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const params = data => $('params').replaceChildren(param('Route', `${cfg.origin.airports.join(' / ')} ↔ ${dest.airports.join(' / ')}`),
    ...(data ? [param('Depart between', `${plainDate(data.window.from)} to ${plainDate(data.window.to)}`)] : []), param('Stay', range(data?.nights ?? settings(cfg, dest).nights)), param('Trip', 'Return, economy'), param('Source', 'Kiwi.com'));
  params();

  const loaded = await load(dest);
  if ($('pick').value !== dest.id) return; // another destination was chosen while this one loaded
  const data = loaded.state === 'ok' && upcoming(loaded.data, now());
  if (loaded.state === 'none') {
    $('lede').textContent = `No fares have been fetched for ${dest.city} yet.`;
    notice(h('p', {}, 'Run ', h('code', {}, `node fetch-fares.mjs ${dest.id}`), ' to add them.'));
  } else if (loaded.state === 'failed') {
    $('lede').textContent = `Fares for ${dest.city} could not be loaded.`;
    notice(h('p', {}, 'Check your connection and try again.'), h('button', { type: 'button', class: 'ghost', onclick: () => { loads.delete(dest.id); show(); } }, 'Try again'));
  } else if (!data.fares.length) {
    $('lede').textContent = `Every saved fare for ${dest.city} has already departed.`;
    notice(h('p', {}, `${checkedOn(data)}. New fares need to be fetched.`));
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
    if (age > STALE_DAYS) notice(h('p', {}, h('strong', {}, `These fares are ${age} days old. `), 'Use them as a guide and check the live price before you plan around them.'));
    $('fares').hidden = false;
    renderChoices();
  }
  renderCompare();
}

async function start() {
  try {
    const r = await fetch('destinations.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    cfg = validateConfig(await r.json());
  } catch (e) {
    console.warn(e.message);
    $('lede').textContent = 'The destination list could not be loaded.';
    $('compare').hidden = true;
    return notice(h('p', {}, 'Check your connection and try again.'), h('button', { type: 'button', class: 'ghost', onclick: () => location.reload() }, 'Try again'));
  }
  $('pick').replaceChildren(h('option', { value: '', disabled: true, hidden: true }, 'Choose'), ...cfg.destinations.map(d => h('option', { value: d.id }, `${d.city}, ${d.country}`)));
  $('pick').disabled = false;
  $('pick').addEventListener('change', () => { location.hash = $('pick').value; });
  $('to-compare').addEventListener('click', () => { $('compare').scrollIntoView(); $('compare-title').focus({ preventScroll: true }); });
  addEventListener('hashchange', () => { scrollTo(0, 0); show(); });
  for (const id of ['bag', 'nonstop']) $(id).addEventListener('change', renderChoices);
  const step = n => () => { index += n * (wide.matches ? 2 : 1); renderPicker(); };
  $('prev').addEventListener('click', step(-1));
  $('next').addEventListener('click', step(1));
  $('jump').addEventListener('click', () => pick(day(cheapest(chosenFares()).out.dep)));
  wide.addEventListener('change', () => current && renderPicker());
  show();
}
start();
