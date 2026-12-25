'use strict';

// Checks everything a caller sends. Unknown fields are refused, so a typing mistake is an error.

const { ApiError } = require('./errors');
const { isZone, toUtc } = require('./timezone');

const FIELDS = ['title', 'start', 'end', 'timeZone', 'firstDay', 'lastDay', 'place', 'details', 'link', 'revision'];
const invalid = (field, message) => new ApiError(400, 'invalid_input', `${field} ${message}`, { field });

function checkObject(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'invalid_input', 'The body must be a JSON object.');
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw new ApiError(400, 'invalid_input', `The body has an unknown field. Allowed: ${allowed.join(', ')}.`);
}

/** The lengths are those of the columns in README.md. Always check them before writing. */
function text(body, field, max, { required = false, lines = false } = {}) {
  const value = body[field] ?? '';
  if (typeof value !== 'string' || !value.isWellFormed()) throw invalid(field, 'must be a text.');
  const clean = value.replace(/\r\n?/g, '\n').trim();
  if ((lines ? /[^\P{Cc}\n\t]/u : /\p{Cc}/u).test(clean)) throw invalid(field, lines ? 'has control characters.' : 'must be one line without control characters.');
  if (required && !clean) throw invalid(field, 'is missing.');
  if (clean.length > max) throw invalid(field, `can have at most ${max} characters.`);
  return clean;
}

function isRealDay(day) {
  const time = Date.parse(`${day}T00:00:00Z`);
  // 2027-02-30 is either not parsed or moves to March.
  return day >= '2000-01-01' && day <= '2099-12-31' && !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
}

function day(body, field) {
  const value = body[field];
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || !isRealDay(value)) throw invalid(field, 'must be a real day like 2027-03-28, from 2000 to 2099.');
  return value;
}

function localTime(body, field, zone) {
  const value = body[field];
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/.test(value) || !isRealDay(value.slice(0, 10))) {
    throw invalid(field, 'must be a real local time like 2027-03-29T09:00, without an offset, from 2000 to 2099.');
  }
  const utc = toUtc(zone, value);
  if (utc === null) throw invalid(field, `does not exist in ${zone}: the clock skips it when daylight saving time starts.`);
  return { value, utc };
}

function readLink(body) {
  const value = text(body, 'link', 255);
  if (!value) return '';
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw invalid('link', 'must start with https:// or http://.');
  if (url.href.length > 255) throw invalid('link', 'can have at most 255 characters.');
  return url.href; // Percent-encoded, so it cannot hold a line break or a letter outside ASCII.
}

function readRevision(body) {
  const { revision } = body;
  if (revision === undefined) return null;
  if (!Number.isInteger(revision) || revision < 1 || revision > 1e6) throw invalid('revision', 'must be the number you got with the event or link.');
  return revision;
}

function readEvent(body) {
  checkObject(body, FIELDS);
  const event = {
    title: text(body, 'title', 200, { required: true }),
    place: text(body, 'place', 200),
    details: text(body, 'details', 5000, { lines: true }),
    link: readLink(body),
  };
  if (body.firstDay !== undefined || body.lastDay !== undefined) {
    if (body.start !== undefined || body.end !== undefined || body.timeZone !== undefined) {
      throw invalid('firstDay', 'and lastDay are for all-day events. Send them, or start, end and timeZone, not both.');
    }
    const first = day(body, 'firstDay');
    const last = body.lastDay === undefined ? first : day(body, 'lastDay');
    if (last < first) throw invalid('lastDay', 'is before firstDay.');
    return { ...event, allDay: true, start: first, end: last, timeZone: '' };
  }
  if (!isZone(body.timeZone)) throw invalid('timeZone', 'must be a name like Europe/Berlin, or UTC.');
  const start = localTime(body, 'start', body.timeZone);
  const end = localTime(body, 'end', body.timeZone);
  if (end.utc <= start.utc) throw invalid('end', 'must be after start.');
  return { ...event, allDay: false, start: start.value, end: end.value, timeZone: body.timeZone };
}

/** For cancel, replace and revoke: only the number of the version that the caller has seen. */
function readOnlyRevision(body) {
  checkObject(body, ['revision']);
  const revision = readRevision(body);
  if (revision === null) throw invalid('revision', 'is missing.');
  return revision;
}

function readLabel(body) {
  checkObject(body, ['label']);
  return text(body, 'label', 100, { required: true });
}

module.exports = { readEvent, readRevision, readOnlyRevision, readLabel };
