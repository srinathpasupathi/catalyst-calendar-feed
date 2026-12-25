'use strict';

// The only file that talks to Catalyst.

const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');

const EVENTS = 'EventRevisions';
const LINKS = 'FeedLinks';
const EVENT_FIELDS = 'ROWID, event_id, revision_no, write_token, saved_at_ms, event_state, event_title, starts_at, ends_at, ' +
  'time_zone, event_place, event_link, event_details';
const LINK_FIELDS = 'ROWID, link_id, revision_no, token_hash, saved_at_ms, link_state, link_label';
const PAGE = 300; // The most rows one ZCQL query returns.
const MAX_PAGES = 20;

// ZCQL has no bound parameters. A value goes into a query only if it matches its
// pattern, and none of these patterns allows a quote.
const SAFE = {
  id: /^[a-z0-9][a-z0-9-]{0,35}$/,
  hash: /^[0-9a-f]{64}$/,
  number: /^\d{1,20}$/,
};

function safe(kind, value) {
  const text = String(value);
  if (!SAFE[kind].test(text)) throw new Error(`Refusing to put this ${kind} into a query.`);
  return text;
}

const filled = (row) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== ''));

const eventRow = (event) => filled({
  revision_key: `${event.id}:${event.revision}`, // unique
  event_id: event.id,
  revision_no: event.revision,
  write_token: event.token,
  saved_at_ms: event.savedAt,
  event_state: event.cancelled ? 'cancelled' : 'confirmed',
  event_title: event.title,
  starts_at: event.start,
  ends_at: event.end,
  time_zone: event.timeZone,
  event_place: event.place,
  event_link: event.link,
  event_details: event.details,
});

// Integers come back as text, and an empty column as null.
const toEvent = (row) => ({
  id: row.event_id,
  revision: Number(row.revision_no),
  token: row.write_token,
  savedAt: Number(row.saved_at_ms),
  cancelled: row.event_state === 'cancelled',
  title: row.event_title,
  allDay: !row.time_zone,
  start: row.starts_at,
  end: row.ends_at,
  timeZone: row.time_zone || '',
  place: row.event_place || '',
  link: row.event_link || '',
  details: row.event_details || '',
});

const linkRow = (link) => ({
  link_key: `${link.id}:${link.revision}`, // unique
  link_id: link.id,
  revision_no: link.revision,
  token_hash: link.token,
  saved_at_ms: link.savedAt,
  link_state: link.active ? 'active' : 'revoked',
  link_label: link.label,
});

const toLink = (row) => ({
  id: row.link_id,
  revision: Number(row.revision_no),
  token: row.token_hash,
  savedAt: Number(row.saved_at_ms),
  active: row.link_state === 'active',
  label: row.link_label,
});

async function connect(req) {
  // Admin scope: calendar apps cannot sign in, and editors have a key of this app
  // instead of a Catalyst login. index.js has checked the key before this runs, and
  // the feed checks its token before it reads any event.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const datastore = new Datastore(app);

  const query = async (table, zcql) => ((await datastore.executeZCQLQuery(zcql)) || []).map((row) => row[table]);
  const one = async (table, fields, convert, rest) => {
    const [row] = await query(table, `SELECT ${fields} FROM ${table} WHERE ${rest} LIMIT 1`);
    return row ? convert(row) : null;
  };
  const event = (rest) => one(EVENTS, EVENT_FIELDS, toEvent, rest);
  const link = (rest) => one(LINKS, LINK_FIELDS, toLink, rest);

  /** All rows, page by page. A row that is added meanwhile may come with the next request instead. */
  async function all(table, fields, convert) {
    const rows = [];
    let last = '0';
    for (let page = 0; page < MAX_PAGES; page++) {
      const found = await query(table, `SELECT ${fields} FROM ${table} WHERE ROWID > ${safe('number', last)} ORDER BY ROWID ASC LIMIT ${PAGE}`);
      rows.push(...found.map(convert));
      if (found.length < PAGE) return rows;
      last = found.at(-1).ROWID;
    }
    // A calendar with missing events looks complete, so an error is better.
    throw new Error(`${table} has ${PAGE * MAX_PAGES} rows or more. See "When not to use this" in README.md.`);
  }

  return {
    latestEvent: (id) => event(`event_id = '${safe('id', id)}' ORDER BY revision_no DESC`),
    eventRevision: (id, revision) => event(`event_id = '${safe('id', id)}' AND revision_no = ${safe('number', revision)}`),
    allEvents: () => all(EVENTS, EVENT_FIELDS, toEvent),
    async insertEvent(row) { await datastore.table(EVENTS).insertRow(eventRow(row)); },

    latestLink: (id) => link(`link_id = '${safe('id', id)}' ORDER BY revision_no DESC`),
    linkRevision: (id, revision) => link(`link_id = '${safe('id', id)}' AND revision_no = ${safe('number', revision)}`),
    linkByHash: (hash) => link(`token_hash = '${safe('hash', hash)}'`),
    allLinks: () => all(LINKS, LINK_FIELDS, toLink),
    async insertLink(row) { await datastore.table(LINKS).insertRow(linkRow(row)); },
  };
}

module.exports = { connect };
