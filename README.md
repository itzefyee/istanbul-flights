# Fare report

A static travel site: return fares by date, multi-stop itineraries, and a side-by-side comparison of every destination.
There is no build step and no dependency to install.

- `destinations.json` is the only place where the origin, currency, dates, destinations and features are set.
- `index.html` and `app.mjs` are the one page that shows any destination.
- `fetch-fares.mjs` gets fares from Kiwi.com, writes `data/<id>.json` and adds the prices to `data/history/<id>.csv`.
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
| `dealScore` | How many of the other dates cost more than the chosen one |

The risk badge uses the shortest time between two tickets.
Under 6 hours is high, under 24 hours or a change of airport is medium, anything else is lower.

The price label, for example "Cheaper than 85% of the 76 priced dates in this window", compares dates inside the current search only.
It uses the cheapest fare of each date, and only fares with the same bag and non-stop choice.
A date with the same price does not count as more expensive.
There is no label when fewer than 14 dates have a price, or when no date costs more.
It does not say whether a price is good for the time of year, because there is not enough price history yet.

## Refresh fares

You need Node.js 20 or newer.

```sh
node fetch-fares.mjs istanbul
node fetch-fares.mjs all
node fetch-fares.mjs istanbul --fresh
```

- The search window starts today, in the origin's time zone, and runs for `windowDays`.
- If any search fails or nothing is found, the old file is kept and the script exits with an error.
- Every good answer is kept in `.raw/cache/` for 12 hours.
  After a failure, run it again without `--fresh`: it asks Kiwi only for the searches that are missing.
  A run on the next day covers other dates, so it starts again.
- `--fresh` ignores the saved answers and asks for everything again.
- After a failed search the script waits 3 seconds, then twice as long each time, up to 60 seconds.
  It gives up on a search after 15 minutes.
- "Checked on" is the time of the oldest answer used, so reused answers never look newer than they are.
- Raw Kiwi answers are saved in `.raw/`, which Git ignores, so a price can be traced to its source.
- Expect about 7 to 15 minutes per destination, because Kiwi slows down fast callers.
- The page hides flights that have already left, and warns when fares are more than 14 days old.

### Price history

After each successful fetch, the saved fares are added to `data/history/<id>.csv`, with the columns `checkedAt,departure,bag,nonstop,price`.
`bag` and `nonstop` are 1 for yes and 0 for no.
A run that only reused saved answers adds nothing.
Commit these files, because older prices cannot be fetched again.

The page does not use the history yet.
Add "against the usual for this month" to the price label only when a departure month has 8 or more snapshots across 8 or more weeks.

## Test

```sh
node --test test.mjs page.test.mjs
```

- `test.mjs` checks the rules, the configuration, the saved fares and the fetch script.
  It uses a fake Kiwi in a temporary copy of the project, so it never calls Kiwi or changes your files.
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
  The same search often works a few seconds later, so the script sends one at a time and keeps trying, with growing waits.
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
