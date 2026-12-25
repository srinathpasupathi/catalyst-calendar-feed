# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

Calendar feed on Catalyst by Zoho: one web client, one Advanced I/O function (stack `node24`), two Data Store tables.

## Layout

- `functions/calendar_feed/index.js`: routes, editor key, ETag, error answers
- `lib/input.js`: checks events and labels. Pure
- `lib/calendar.js`: revisions of events and links, and which feed address is valid
- `lib/ics.js`: events to iCalendar text (RFC 5545). Pure
- `lib/timezone.js`: local time to UTC, and the VTIMEZONE block, from the time zone data in Node.js. Pure
- `lib/catalyst.js`: the only file that calls Catalyst
- `client/`: the page. Plain HTML, CSS and JavaScript, no build step
- `test/fake-datastore.js`: a fake behind the real SDK. The tables come from `README.md`

## Commands

- `npm run setup`, then `npm test`. Use Node 24.
- `npm run preview` to see the page. The editor key is `editor`.
- `catalyst deploy`. Ask the user first.

## Catalyst rules this code relies on

- The SDK is `@zcatalyst/*` 1.x with exact versions. On Node 20 a loose install silently gives 0.0.x. Don't add `zcatalyst-sdk-node`, it is [deprecated](https://docs.catalyst.zoho.com/en/announcements/2026/js-sdk-launch/).
- Pass `{ scope: 'admin' }` to `zcAuth.init`. Always pass the app to the service class, so calls run with the scope you chose.
- Only an insert into a unique column is a safe claim. A conditional UPDATE is not a lock.
- The SDK sends a write again after a socket error. On `DUPLICATE_VALUE`, compare the token before you decide that someone else won.
- ZCQL `=` ignores case, a unique column does not. IDs are lower case only.
- One ZCQL query returns at most 300 rows by default. Read on with `ROWID > last` until fewer come back.
- Check the length of a text before you write it to a Var Char column.
- Integers come back as text. Convert in `lib/catalyst.js` only.
- Catalyst answers HEAD with a 405 before the function runs.
- SDK errors are plain objects. Log `code`, `message` and `statusCode`, never the whole error.

## Don't change

- Rows are only added, never updated. The highest revision counts. Drop old events only after picking the highest revision.
- The UID is `ID@CALENDAR_UID_DOMAIN` and never changes. `SEQUENCE` goes up with each revision.
- The feed has no current time in it, so the same events give the same bytes and the same ETag.
- Lines are folded at 75 bytes, not characters. Titles, places and details go through `escapeText()`.
- Cancelled events stay in the feed with `STATUS:CANCELLED`.
- Only the SHA-256 of a feed token is stored. Unknown, replaced and ended addresses get the same 404.
- Never log the path of a request: a feed address is a secret. Keep the feed out of shared caches.
- An unset `EDITOR_KEY` closes the editor routes.
- Every value in ZCQL goes through `safe()`. The page uses `textContent`, never `innerHTML`.
- Use only made-up events in tests. Never commit `catalyst-config.json`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
