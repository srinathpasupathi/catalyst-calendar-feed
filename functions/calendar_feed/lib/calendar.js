'use strict';

// Events and feed links. Both work the same way: nothing is changed, a change is a
// new row with the next number, and the row with the highest number counts.
// The key of a row is ID and number, in a unique column. So if two people change
// the same thing at the same moment, one row gets in and the other person is told.
// `store` is lib/catalyst.js.

const crypto = require('node:crypto');
const { ApiError } = require('./errors');
const { buildCalendar, span } = require('./ics');
const { DAY } = require('./timezone');

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const CONTENT = ['title', 'place', 'details', 'link', 'allDay', 'start', 'end', 'timeZone', 'cancelled'];

function presentEvent(event) {
  const { id, revision, title, place, details, link, cancelled, savedAt } = event;
  const when = event.allDay ? { firstDay: event.start, lastDay: event.end } : { start: event.start, end: event.end, timeZone: event.timeZone };
  return { id, revision, title, ...when, place, details, link, cancelled, savedAt: new Date(savedAt).toISOString() };
}

const presentLink = ({ id, revision, label, active, savedAt }) => ({ id, revision, label, active, savedAt: new Date(savedAt).toISOString() });

/** Inserts the next version. Returns false if someone else was first. */
async function insertNext(insert, find, row) {
  try {
    await insert(row);
    return true;
  } catch (error) {
    if (error?.code !== 'DUPLICATE_VALUE') throw error;
    // The SDK sends a write again after a dropped connection, so this may be our own row.
    return (await find(row.id, row.revision))?.token === row.token;
  }
}

async function addRevision(id, content, base, store, now) {
  const current = await store.latestEvent(id);
  // The same request again, for example after a lost answer.
  if (current && CONTENT.every((field) => current[field] === content[field])) return { status: 200, event: presentEvent(current) };
  if ((current?.revision ?? null) !== base) {
    throw new ApiError(409, 'changed', current
      ? 'This event exists already or has changed. Look at it, and send its revision number to change it.'
      : 'There is no such event. Leave out the revision to create it.', current ? { event: presentEvent(current) } : {});
  }
  const event = { ...content, id, revision: (base ?? 0) + 1, savedAt: now(), token: crypto.randomUUID() };
  if (!await insertNext(store.insertEvent, store.eventRevision, event)) {
    throw new ApiError(409, 'changed', 'Someone else has just changed this event.', { event: presentEvent(await store.latestEvent(id)) });
  }
  return { status: base === null ? 201 : 200, event: presentEvent(event) };
}

const saveEvent = (id, content, base, store, now = Date.now) => addRevision(id, { ...content, cancelled: false }, base, store, now);

async function cancelEvent(id, base, store, now = Date.now) {
  const seen = await store.eventRevision(id, base);
  if (!seen) throw new ApiError(404, 'not_found', 'There is no such event, or not with this revision.');
  return addRevision(id, { ...seen, cancelled: true }, base, store, now);
}

/** Of all rows, the one with the highest number for each ID. */
function newest(rows) {
  const latest = new Map();
  for (const row of rows) if (!(latest.get(row.id)?.revision >= row.revision)) latest.set(row.id, row);
  return [...latest.values()];
}

async function listEvents(store) {
  return newest(await store.allEvents())
    .map((event) => ({ event, start: span(event)[0] }))
    .sort((a, b) => b.start - a.start)
    .map(({ event }) => presentEvent(event));
}

/** Only the hash is stored. The token itself is shown once and cannot be read again. */
function newToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, hash: sha256(token) };
}

async function createLink(label, store, now = Date.now) {
  const { token, hash } = newToken();
  const link = { id: crypto.randomUUID(), revision: 1, label, active: true, savedAt: now(), token: hash };
  if (!await insertNext(store.insertLink, store.linkRevision, link)) throw new Error('A new random ID was already taken.');
  return { link: presentLink(link), token };
}

/** Ends the old address and, unless `active` is false, makes a new one. Both are the same single insert. */
async function changeLink(id, base, active, store, now = Date.now) {
  const current = await store.latestLink(id);
  if (!current) throw new ApiError(404, 'not_found', 'There is no such link.');
  const conflict = () => new ApiError(409, 'changed', 'This link has been changed since. Load the list again.');
  if (current.revision !== base) throw conflict();
  const { token, hash } = newToken(); // A revoked link gets one too, but nobody ever sees it.
  const link = { ...current, revision: base + 1, active, savedAt: now(), token: hash };
  if (!await insertNext(store.insertLink, store.linkRevision, link)) throw conflict();
  return active ? { link: presentLink(link), token } : { link: presentLink(link) };
}

async function listLinks(store) {
  return newest(await store.allLinks()).sort((a, b) => b.savedAt - a.savedAt).map(presentLink);
}

/** Returns { body, etag }. An unknown, replaced or revoked address gets the same 404. */
async function readFeed(token, store, { name, uidDomain, pastDays, now = Date.now }) {
  const hash = sha256(token);
  const link = await store.linkByHash(hash);
  const current = link ? await store.latestLink(link.id) : null;
  if (!current || !current.active || current.token !== hash) throw new ApiError(404, 'not_found', 'There is no calendar at this address.');
  const oldest = now() - pastDays * DAY;
  const events = newest(await store.allEvents()).filter((event) => span(event)[1] >= oldest);
  const body = Buffer.from(buildCalendar(events, { name, uidDomain }));
  return { body, etag: `"${sha256(body).slice(0, 32)}"` };
}

module.exports = { saveEvent, cancelEvent, listEvents, createLink, changeLink, listLinks, readFeed };
