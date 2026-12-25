# Calendar feed on Catalyst by Zoho

Publish events from Catalyst by Zoho Data Store as an .ics feed that people subscribe to in their calendar app.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

## What it does

- Lets an editor add, change and cancel events on a small page or through the API.
- Gives each person or group a private feed address. You can replace or end one address without touching the others.
- Writes iCalendar text with folded lines, escaped text, all-day events, and time zones that include daylight saving changes.
- Keeps a cancelled event in the feed, marked as cancelled, so that calendar apps can take it away.
- Answers with an ETag, so an app that asks again gets a short 304 if nothing has changed.

```text
client/       events and feed links
  -> /server/calendar_feed/events, /links   (x-editor-key)
calendar app
  -> /server/calendar_feed/feeds/TOKEN.ics  (the token is the access check)
       lib/input.js     checks what editors send
       lib/calendar.js  versions of events and links
       lib/ics.js       events to iCalendar text
       lib/timezone.js  local times, UTC, daylight saving changes
       lib/catalyst.js  the only file that calls Catalyst
         Data Store   every version of every event and link
```

## How changes work

A change never overwrites anything. It adds a row with the next revision number, and the row with the highest number counts. The event's ID and revision together are a unique column, so if two editors change the same event at once, one gets in and the other gets a 409 with the current event. The revision also gives the `SEQUENCE` that calendar apps use to recognise a newer version.

Feed links work the same way. Replacing a link adds one row that holds the new token, and that same row ends the old address.

## Status

- **Tested locally** with 31 automated tests on Node.js 24. They run the real `@zcatalyst` packages against a small fake of Data Store, and read the feed with [ical.js](https://github.com/kewisch/ical.js), a separate iCalendar parser.
- **Tested live** on 25 December 2026 in the Development environment, India data centre: every route, the feed's headers and 304 answers, a Berlin event before and after the clock change of 28 March 2027, 20 overlapping changes to one event, and replacing against ending one link. A replaced address got a 404 at the next request, 10 of 10 times. [RESULTS.md](RESULTS.md) has the details.
- **The page** was used at desktop and phone width, in light and dark, from a local server that passed its calls to the live function. It was not deployed as a web client.
- **No calendar app has subscribed to this feed yet.** How Google Calendar, Apple Calendar and Outlook show it is not tested.
- Not tested: the Production environment, other data centres, and calendars with thousands of rows.

## Quickest way

Clone the repo, open it in a coding agent, and paste the prompt from [PROMPT.md](PROMPT.md).

To look at the page first, run `npm run setup` and `npm run preview`. It needs no Catalyst project.

## Doing it yourself

You need Node.js 22 or later (I use 24), a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

2. In the console, open **Data Store** and create two tables. Set **Is Unique** when you create the column: it can't be changed later.

   `EventRevisions`

   | Column | Type | Settings |
   | --- | --- | --- |
   | `revision_key` | Var Char, 50 | **Unique** and **Mandatory** |
   | `event_id` | Var Char, 36 | Mandatory |
   | `revision_no` | Int | Mandatory |
   | `write_token` | Var Char, 36 | Mandatory |
   | `saved_at_ms` | BigInt | Mandatory |
   | `event_state` | Var Char, 10 | Mandatory |
   | `event_title` | Var Char, 200 | Mandatory |
   | `starts_at` | Var Char, 16 | Mandatory |
   | `ends_at` | Var Char, 16 | Mandatory |
   | `time_zone` | Var Char, 64 | |
   | `event_place` | Var Char, 200 | |
   | `event_link` | Var Char, 255 | |
   | `event_details` | Text | |

   `FeedLinks`

   | Column | Type | Settings |
   | --- | --- | --- |
   | `link_key` | Var Char, 50 | **Unique** and **Mandatory** |
   | `token_hash` | Var Char, 64 | **Unique** and **Mandatory** |
   | `link_id` | Var Char, 36 | Mandatory |
   | `revision_no` | Int | Mandatory |
   | `saved_at_ms` | BigInt | Mandatory |
   | `link_state` | Var Char, 10 | Mandatory |
   | `link_label` | Var Char, 100 | Mandatory |

   Then open **Scopes & Permissions** of both tables and remove every permission from the **App User** role. New tables let that role read every row. The function uses admin scope, so it doesn't need them.

3. Copy the config file. Git ignores the copy.

   ```bash
   cp functions/calendar_feed/catalyst-config.example.json functions/calendar_feed/catalyst-config.json
   ```

   | Variable | Value |
   | --- | --- |
   | `EDITOR_KEY` | A long random value, for example from `openssl rand -hex 32`. Without it, the editor routes answer 401 |
   | `CALENDAR_NAME` | The name people see in their calendar app |
   | `CALENDAR_UID_DOMAIN` | A domain name of yours. It becomes part of every event's UID, so **choose it once and never change it** |
   | `FEED_PAST_DAYS` | Optional. Events that ended longer ago leave the feed. Default 90 |

4. Test and deploy the function and the page. If the project already has a web client, this replaces it.

   ```bash
   npm run setup
   npm test
   catalyst deploy
   ```

5. Open `/app/index.html` on your project's domain, enter the editor key, add an event and create a feed link. Copy the address straight away: it is shown once.

6. Subscribe to the address in a calendar app. Choose "subscribe" or "from URL", not "import": an import is a copy that never changes.

## API

Everything except the feed needs the `x-editor-key` header. `URL` ends in `/server/calendar_feed`. You choose the ID of an event: lower case letters, digits and `-`, up to 36 characters.

```bash
# Create. Times are local, without an offset.
curl -X PUT "$URL/events/spring-meeting" -H "x-editor-key: $KEY" -H "content-type: application/json" \
  -d '{"title":"Spring meeting","start":"2027-03-29T18:00","end":"2027-03-29T19:30","timeZone":"Europe/Berlin","place":"Room 2"}'

# Change. Send the whole event and the revision you have seen.
curl -X PUT "$URL/events/spring-meeting" -H "x-editor-key: $KEY" -H "content-type: application/json" \
  -d '{"revision":1,"title":"Spring meeting","firstDay":"2027-03-29","lastDay":"2027-03-30"}'

curl -X POST "$URL/events/spring-meeting/cancel" -H "x-editor-key: $KEY" \
  -H "content-type: application/json" -d '{"revision":2}'
curl "$URL/events" -H "x-editor-key: $KEY"

# Feed links. The answer to the first two holds "feedPath", once.
curl -X POST "$URL/links" -H "x-editor-key: $KEY" -H "content-type: application/json" -d '{"label":"Team"}'
curl -X POST "$URL/links/LINK_ID/replace" -H "x-editor-key: $KEY" -H "content-type: application/json" -d '{"revision":1}'
curl -X POST "$URL/links/LINK_ID/revoke" -H "x-editor-key: $KEY" -H "content-type: application/json" -d '{"revision":2}'
curl "$URL/links" -H "x-editor-key: $KEY"
```

An event has a `title`, and either `start`, `end` and `timeZone`, or `firstDay` and `lastDay` for whole days, both included. `place`, `details` and `link` are optional. Saving a cancelled event again brings it back.

| Code | Meaning |
| --- | --- |
| 201 | Created |
| 200 | Changed, or already exactly like this |
| 304 | The feed has not changed since the ETag that was sent |
| 400 | A field is wrong. `field` names it, and `error.message` says why |
| 401 | The editor key is missing or wrong |
| 404 | No such event or link. A replaced or ended feed address gets the same answer as one that never existed |
| 409 | Someone changed it first, or it exists already. For an event, `event` in the answer is the current version |
| 413 | The body is over 64 KB. That is this example's own limit |
| 429 | Too much at once. Try again after a few seconds. Catalyst can also send its own 429, without this format |

## Things that can catch you out

- **The calendar app decides when it looks again.** That can take hours, and the feed can only suggest an hour. Don't use a feed for changes that people must see at once.
- **Anyone with a feed address can read the whole calendar.** People forward addresses and paste them into other services. Give each group its own link, so you can replace one. A replaced address stops at the next request, but events that an app has already copied may stay there.
- **A HEAD request gets a 405 from Catalyst** before the function runs. If a service checks your address with HEAD first, it may call the feed broken. GET works.
- **How a cancelled event looks is up to the app.** Some remove it, some show it as cancelled.
- **A local time can be missing or happen twice.** When daylight saving time starts, the skipped hour is refused with a 400. When it ends, one hour happens twice, and iCalendar takes the first. For the second one, enter the event in UTC.
- **Use a place name such as `Europe/Berlin`, not an offset.** An offset is wrong for half of the year.
- **Time zone rules change.** The feed uses the time zone data in the function's Node.js. An event keeps its local time, and its UTC time follows when that data is updated. On 25 December 2026 a `node24` function had version 2026e, one release behind.
- **Never change `CALENDAR_UID_DOMAIN` or an event's ID.** Calendar apps would see new events beside the old ones.
- **Create the columns with the lengths above.** The function checks every text against them and refuses a longer one. If you change a length, change it in `lib/input.js` too.
- **Keep the three unique columns unique.** The revisions depend on them. A conditional UPDATE is not a lock, so this example has no UPDATE at all.
- **Every feed request reads all revisions.** If you change events very often, delete old revisions, but never the highest one of an event or a link.
- **On Node 20, `npm install` without exact versions gives you the wrong SDK.** The 1.x `@zcatalyst` packages need Node 22, so npm quietly picks an old 0.0.x release. The versions here are pinned, and a test checks them.
- **A deploy replaces the environment variables** of the function with the ones in `catalyst-config.json`.

## When not to use this

- You need repeating events. This example has none: enter each date as its own event.
- You want to invite people and see who comes. That needs a calendar service with invitations.
- Each person has to see different events. Here all links show the same calendar.
- You have thousands of events. The function stops with an error at 6,000 rows, counting all revisions, instead of leaving events out.
- Your team already shares a calendar in Zoho Calendar, Google Calendar or Outlook. Those can publish a feed themselves.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API
- [catalyst-audit-log](https://github.com/srinathpasupathi/catalyst-audit-log): record who did what, and notice later changes
- [catalyst-cron-heartbeat](https://github.com/srinathpasupathi/catalyst-cron-heartbeat): get an alert when a scheduled job did not run
- [catalyst-feature-flags](https://github.com/srinathpasupathi/catalyst-feature-flags): switch features on for some users without a deployment

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
