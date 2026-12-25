'use strict';

// Events to iCalendar text, after RFC 5545. Pure: the same events give the same bytes.

const { DAY, toUtc, stamp, timezoneLines } = require('./timezone');

const MAX_LINE_BYTES = 75; // without the line break

/** Folds a long line. Counts bytes, not characters, and never cuts inside a character. */
function fold(line) {
  let folded = '';
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > MAX_LINE_BYTES) {
      folded += '\r\n ';
      bytes = 1; // The space at the start of the next line counts too.
    }
    folded += character;
    bytes += size;
  }
  return folded;
}

/** For values of the type TEXT. Not for links, dates or parameters. */
function escapeText(text) {
  return text.replace(/[\\;,]/g, '\\$&').replace(/\r\n|\r|\n/g, '\\n');
}

const utc = (time) => `${stamp(time)}Z`;
const dateOnly = (day) => day.replaceAll('-', '');
const localTime = (local) => `${local.replace(/[-:]/g, '')}00`;

/** When an event starts and ends, as UTC. An all-day event has no time zone, so its days are taken as UTC here. */
function span(event) {
  if (event.allDay) return [Date.parse(event.start), Date.parse(event.end) + DAY];
  // A time that was right when it was saved can fall into a gap after new time zone data.
  const time = (local) => toUtc(event.timeZone, local) ?? Date.parse(`${local}:00Z`);
  return [time(event.start), time(event.end)];
}

function timeLine(name, event, local) {
  if (event.timeZone === 'UTC') return `${name}:${localTime(local)}Z`;
  return `${name};TZID=${event.timeZone}:${localTime(local)}`;
}

function eventLines(event, uidDomain) {
  return [
    'BEGIN:VEVENT',
    `UID:${event.id}@${uidDomain}`, // Never changes, also not when the event does.
    `DTSTAMP:${utc(event.savedAt)}`, // Not the time of this request, or every answer would differ.
    `LAST-MODIFIED:${utc(event.savedAt)}`,
    `SEQUENCE:${event.revision - 1}`,
    `STATUS:${event.cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    `SUMMARY:${escapeText(event.title)}`,
    ...(event.allDay
      // DTEND is the first day after the event.
      ? [`DTSTART;VALUE=DATE:${dateOnly(event.start)}`, `DTEND;VALUE=DATE:${stamp(Date.parse(event.end) + DAY).slice(0, 8)}`]
      : [timeLine('DTSTART', event, event.start), timeLine('DTEND', event, event.end)]),
    ...(event.place ? [`LOCATION:${escapeText(event.place)}`] : []),
    ...(event.details ? [`DESCRIPTION:${escapeText(event.details)}`] : []),
    ...(event.link ? [`URL:${event.link}`] : []),
    'END:VEVENT',
  ];
}

function buildCalendar(events, { name, uidDomain }) {
  const timed = events.map((event) => ({ event, span: span(event) }))
    .sort((a, b) => a.span[0] - b.span[0] || (a.event.id < b.event.id ? -1 : 1));
  const zones = new Map();
  for (const { event, span: [start, end] } of timed) {
    if (event.allDay || event.timeZone === 'UTC') continue;
    const known = zones.get(event.timeZone) || [start, end];
    zones.set(event.timeZone, [Math.min(known[0], start), Math.max(known[1], end)]);
  }
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//catalyst-calendar-feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', // A wish. The calendar app decides.
    ...[...zones].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([zone, [start, end]]) => timezoneLines(zone, start, end)),
    ...timed.flatMap(({ event }) => eventLines(event, uidDomain)),
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

module.exports = { buildCalendar, escapeText, fold, span };
