# Fare report

A static travel site: return fares by date, multi-stop itineraries, and a side-by-side comparison of every destination.
There is no build step and no dependency to install.

- `destinations.json` is the only place where the origin, currency, dates and destinations are set.
- `index.html` and `app.mjs` are the one page that shows any destination.
- `fetch-fares.mjs` gets fares from Kiwi.com and writes `data/<id>.json`.
- `fares.mjs` holds the rules that the page, the script and the test share.

## Add a destination

1. Put a photo in `img/`, about 1600 px wide and under 300 KB.
2. Add an entry to `destinations` in `destinations.json`:

   ```json
   {
     "id": "tokyo",
     "city": "Tokyo",
     "country": "Japan",
     "airports": ["NRT", "HND"],
     "kiwiPlace": "tokyo-japan",
     "images": [{
       "src": "img/tokyo.jpg", "width": 1600, "height": 852,
       "alt": "What the photo shows", "caption": "Short caption.",
       "credit": "Photographer", "creditUrl": "https://...",
       "license": "CC BY-SA 3.0", "licenseUrl": "https://..."
     }]
   }
   ```

3. Run `node fetch-fares.mjs tokyo`.
4. Run `node --test test.mjs`, then look at the page.

The new page is at `#tokyo`.
To remove a destination, delete its entry, its `data/<id>.json` and its photo.

Notes on the fields:

- `kiwiPlace` is the name in Kiwi.com search links.
  To find it, search for the city on kiwi.com and copy the part of the address that looks like `tokyo-japan`.
  Airport codes do not work there: Kiwi opens an empty search form.
- `airports` must list every airport Kiwi may use for the city.
  The script stops if a fare lands anywhere else.
- `nights` and `windowDays` can be set on one destination to override the defaults at the top of the file.
- `trips` is optional.
  A trip is an ordered list of stops, each one a destination id with a number of nights.
  If it starts and ends in the same place, the long flights are priced as one return ticket.
- The first destination in the list is the one shown when the link has no `#id`.

## Refresh fares

You need Node.js 20 or newer.

```sh
node fetch-fares.mjs istanbul
node fetch-fares.mjs all
```

- The search window starts today, in the origin's time zone, and runs for `windowDays`.
- If any search fails or nothing is found, the old file is kept and the script exits with an error.
- Raw Kiwi answers are saved in `.raw/`, which Git ignores, so a price can be traced to its source.
- Expect several minutes per destination, because Kiwi slows down fast callers.
- The page hides flights that have already left, and warns when fares are more than 14 days old.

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
  Every link saved in November returned 404 by late December, so the site links to a dated search instead.
- A browser can call it directly from GitHub Pages, as long as the request has no `Mcp-Session-Id` header.
  The site does not do this.

### `fli` for Google Flights (not used)

- Package `flights` 0.11.1, run with `uvx --from flights`.
  It needs Python and no key.
- It returned nothing in November, even for a control route.
  On 28 December it worked again: 18 results for SIN to BKK, and it also found fares for KUL to IST and KUL to BUD.
- Always test a control route such as SIN to BKK first, because an empty answer can mean the tool is broken.
- Prices came back in USD, so compare with care.
