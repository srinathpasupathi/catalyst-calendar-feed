# Test results

Measured on 25 December 2026 in the Development environment. One short session with made-up events, so these are observations, not guarantees.

## Setup

| | |
| --- | --- |
| Data centre | India |
| Function | Advanced I/O, stack `node24`, which ran Node.js 24.22.3 |
| SDK | `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0 |
| Tables | As in the README, with no permissions for the App User role |

```bash
npm run setup && npm test      # 31 tests, 31 passed
catalyst deploy --only functions:calendar_feed --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
```

## The feed over HTTP

```bash
curl -i "https://YOUR_DOMAIN/server/calendar_feed/feeds/TOKEN.ics"
```

| Check | Result |
| --- | --- |
| `content-type` | `text/calendar;charset=utf-8`. Catalyst took out the space after the semicolon |
| `cache-control` | `private, no-cache`, unchanged |
| `etag` | Unchanged, also when the request asked for gzip or Brotli. The answer was not compressed |
| `content-length` | Not there. Catalyst sent the answer in chunks |
| `If-None-Match` with the ETag, with `W/` before it, or in a list | 304 with an empty body and the same ETag |
| `If-None-Match` with another ETag | 200 with the whole feed |
| After an event was changed | 200 with a new ETag |
| HEAD | 405, from Catalyst |

Catalyst adds a cookie of its own to the answers.

## Times and time zones

The live feed was read with ical.js, using only the VTIMEZONE block in the feed:

| Event in Europe/Berlin | UTC |
| --- | --- |
| 27 March 2027, 18:00, before the clock change | 17:00 |
| 29 March 2027, 18:00, after it | 16:00 |
| 28 March 2027, 02:30, which the clock skips | Refused with a 400 |

The whole-day event from 27 to 28 March came back with dates only and an end of 29 March, as the format wants. Titles and details with a semicolon, commas, line breaks, accents, Japanese text and an emoji came back complete. No line was longer than 75 bytes.

The function had all 418 time zones, with version 2026e of the time zone data. Its conversions were compared with Python's `zoneinfo` for the 15th of every month of 2026 and 2027: 10,028 of 10,032 agreed. The other 4 were all Havana from November 2026 to February 2027. Python used the newer version 2026f there. This is what an outdated rule looks like in practice.

## Changes at the same moment

| Test | Runs | Result in each run |
| --- | --- | --- |
| 20 requests create the same event | 5 | One 201. The stored event was the winner's |
| 20 requests change the same revision | 5 | One 200. The stored event was the winner's |
| 10 replace and 10 end the same link | 5 | One 200. The old address got a 404, and a new address worked if replacing had won |
| 20 changes to one event, started together inside one function | 6 | 1 got in, 19 were told that it had changed |
| 20 changes to one link, started together inside one function | 6 | 1 got in, 19 were told that it had changed |

In the first three rows Catalyst refused 3 to 14 of the 20 requests with its own 429, before they reached the function. All others got a 409. The last two rows have no such refusals.

After a link was replaced, the very next request to the old address got a 404 and the new address a 200, 10 of 10 times. An ended address got a 404 too.

## Access and bad input

| Request | Result |
| --- | --- |
| No editor key, or a wrong one | 401 |
| Offset as a time zone, empty title, unknown field, `javascript:` link, broken JSON | 400 |
| Body of 70 KB | 413 |
| Quotes in an event ID | 404 |
| Old revision number | 409 with the current event |
| Feed address in capital letters | 404 |
| The list of links | Holds no feed token |

## The page

The page ran on a local server that passed its calls to the live function. Adding, changing and cancelling an event, and creating, replacing and ending a link all worked, at 1280 and 375 pixels, in light and dark. A wrong key gave a clear message. Nothing was wider than the screen.

## Not tested

- **Subscribing in Google Calendar, Apple Calendar, Outlook or any other calendar app.** No app has done that yet.
- The page as a deployed web client
- The Production environment and other data centres
- Thousands of rows
