# Fare report

A static travel site: return fares by date, multi-stop itineraries, and a side-by-side comparison of every destination.
There is no build step and no dependency to install.

- `destinations.json` is the only place where the origin, currency, dates, destinations and features are set.
- `index.html` and `app.mjs` are the one page that shows any destination.
- `fetch-fares.mjs` gets fares from Kiwi.com and writes `data/<id>.json`.
- `fares.mjs` holds the rules that the page, the script and the tests share.
- `404.html` is what GitHub Pages shows for a missing address.

## Add a destination

1. Put a photo in `img/`, about 1600 px wide and under 300 KB.
2. Add an entry to `destinations` in `destinations.json`:

   ```json
   {
     "id": "tokyo",
     "enabled": true,
     "city": "Tokyo",
     "country": "Japan",
     "airports": ["NRT", "HND"],
     "kiwiPlace": "tokyo-japan",
     "images": [{
       "src": "img/tokyo.jpg", "width": 1600, "height": 852, "small": "img/tokyo-1080.webp",
       "alt": "What the photo shows", "caption": "Short caption.",
       "credit": "Photographer", "creditUrl": "https://...",
       "license": "CC BY-SA 3.0", "licenseUrl": "https://..."
     }]
   }
   ```

3. Run `node fetch-fares.mjs tokyo`.
4. Run the tests, then look at the page.

The new page is at `#tokyo`.
To hide a destination, set `enabled` to `false`.
To remove it, delete its entry, its `data/<id>.json` and its photo.

Notes on the fields:

- `kiwiPlace` is the name in Kiwi.com search links.
  To find it, search for the city on kiwi.com and copy the part of the address that looks like `tokyo-japan`.
  Airport codes do not work there: Kiwi opens an empty search form.
- `airports` lists the airports you accept for the city.
  Kiwi sometimes answers with another one, for example a return that lands at SZB instead of KUL.
  The script leaves those fares out and prints which airports they used.
- `small` is optional: the same photo about 1080 px wide, for phones.
- `nights` and `windowDays` can be set on one destination to override the defaults at the top of the file.
- `trips` is optional.
  A trip is an ordered list of stops, each one a destination id with a number of nights.
  If it starts and ends in the same place, the long flights are priced as one return ticket.
- The first destination in the list is the one shown when the link has no `#id`.

## Switch things on and off

Both kinds of switch are in `destinations.json`.
A missing switch means on.

- `enabled` on a destination: when `false`, the destination leaves the list and the comparison, its old link shows a "not on this site" message, and trips that stop there are hidden.
  `node fetch-fares.mjs all` skips it, but naming it still works, so fares can be fetched before it is switched on.
- `features` at the top:

| Switch | What it shows |
|---|---|
| `priceTimeline` | The bar for every day under the calendar, with a slider |
| `monthlyBest` | Cheapest date in each month |
| `itineraries` | Itineraries, including separate tickets |
| `comparison` | Compare destinations, which also needs two or more enabled destinations |
| `photos` | All photos |
| `bagWarning` | What a checked bag adds, when the chosen fare has none |
| `splitTicketRisk` | The risk badge on trips with separate tickets |

The risk badge uses the shortest time between two tickets.
Under 6 hours is high, under 24 hours or a change of airport is medium, anything else is lower.

## Refresh fares

You need Node.js 20 or newer.

```sh
node fetch-fares.mjs istanbul
node fetch-fares.mjs all
```

- The search window starts today, in the origin's time zone, and runs for `windowDays`.
- If any search fails or nothing is found, the old file is kept and the script exits with an error.
- Raw Kiwi answers are saved in `.raw/`, which Git ignores, so a price can be traced to its source.
- Expect about 7 to 15 minutes per destination, because Kiwi slows down fast callers.
- The page hides flights that have already left, and warns when fares are more than 14 days old.

## Test

```sh
node --test test.mjs page.test.mjs
```

- `test.mjs` checks the rules, the configuration and the saved fares.
- `page.test.mjs` opens the real page in headless Chrome at phone and desktop size, and forces the loading, empty, error, offline and not-found states.
  It needs Node.js 22 or newer and an installed Chrome.
- `.github/workflows/test.yml` runs both on GitHub for every push and pull request.

## Preview

The page loads JSON files, so it needs a web server:

```sh
python -m http.server 8000
```

Then open http://localhost:8000.

## Flight sources

Checked on 28 December 2026.

### Kiwi.com MCP server (used)

- Address: `https://mcp.kiwi.com`, tool `search-flight`.
- It is free and needs no key, account or session.
- Each search returns at most 15 fares.
- When it is throttling, it answers "Something went wrong." with 0 results.
  That is a failure, not "no flights", and the script treats it that way.
  The same search often works a few seconds later, so the script sends one at a time and keeps trying.
- Its short booking links (`kiwi.com/u/...`) stop working.
  Every November link that was tried in late December returned 404, so the site links to a dated search instead.
- A browser can call it directly from GitHub Pages, as long as the request has no `Mcp-Session-Id` header.
  The site does not do this.

### `fli` for Google Flights (not used)

- Package `flights` 0.11.1, run with `uvx --from flights`.
  It needs Python and no key.
- It returned nothing in November, even for a control route.
  On 28 December it worked again: 18 results for SIN to BKK, and it also found fares for KUL to IST and KUL to BUD.
- Always test a control route such as SIN to BKK first, because an empty answer can mean the tool is broken.
- Prices came back in USD, so compare with care.
