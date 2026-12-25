'use strict';

// Local times, UTC, and the VTIMEZONE block, from the time zone data in Node.js. Pure.
// Offsets are in milliseconds. A local time is "2027-03-29T09:00".

const DAY = 86400000;
const formats = new Map();

function formatFor(zone) {
  if (!formats.has(zone)) {
    formats.set(zone, new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }));
  }
  return formats.get(zone);
}

/** Only names such as Europe/Berlin, and UTC. Not "+02:00": that knows no daylight saving time. */
function isZone(name) {
  if (name === 'UTC') return true;
  if (typeof name !== 'string' || name.length > 64 || !/^[A-Z][A-Za-z_]*(\/[A-Z][A-Za-z0-9_+-]*){1,2}$/.test(name)) return false;
  try {
    formatFor(name);
    return true;
  } catch {
    return false;
  }
}

function offsetAt(zone, time) {
  const p = Object.fromEntries(formatFor(zone).formatToParts(time).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(time / 1000) * 1000;
}

/**
 * Returns the UTC time of a local time, or null if the clock skips it. In the
 * hour that happens twice it is the first one, as RFC 5545, 3.3.5 says.
 */
function toUtc(zone, local) {
  const asUtc = Date.parse(`${local}:00Z`);
  if (zone === 'UTC') return asUtc;
  const offsets = [offsetAt(zone, asUtc - DAY), offsetAt(zone, asUtc + DAY)];
  const times = offsets.map((offset) => asUtc - offset).filter((time, i) => offsetAt(zone, time) === offsets[i]);
  return times.length ? Math.min(...times) : null;
}

/** Every change of the clock between two times: { time, from, to }. */
function changes(zone, start, end) {
  const found = [];
  let before = offsetAt(zone, start);
  for (let low = start; low < end; low += 7 * DAY) {
    const after = offsetAt(zone, low + 7 * DAY);
    if (after === before) continue;
    let [a, b] = [low, low + 7 * DAY];
    while (b - a > 1000) {
      const middle = Math.floor((a + b) / 2000) * 1000;
      if (offsetAt(zone, middle) === before) a = middle; else b = middle;
    }
    found.push({ time: b, from: before, to: after });
    before = after;
  }
  return found;
}

const stamp = (time) => new Date(time).toISOString().replace(/[-:]/g, '').slice(0, 15); // 20270328T020000

function offsetText(offset) {
  const seconds = Math.abs(offset) / 1000;
  const two = (n) => String(n).padStart(2, '0');
  const rest = seconds % 60;
  return `${offset < 0 ? '-' : '+'}${two(Math.floor(seconds / 3600))}${two(Math.floor(seconds / 60) % 60)}${rest ? two(rest) : ''}`;
}

/**
 * The lines of a VTIMEZONE that is right from `start` to `end`. It lists each
 * change of the clock by its date, so no rule for later years is guessed.
 */
function timezoneLines(zone, start, end) {
  const from = Math.floor(start / 1000) * 1000 - 400 * DAY;
  const list = changes(zone, from, end + 7 * DAY);
  const first = offsetAt(zone, from);
  const block = (daylight, dtstart, offsetFrom, offsetTo) => {
    const name = daylight ? 'DAYLIGHT' : 'STANDARD';
    return [`BEGIN:${name}`, `DTSTART:${dtstart}`, `TZOFFSETFROM:${offsetText(offsetFrom)}`, `TZOFFSETTO:${offsetText(offsetTo)}`, `END:${name}`];
  };
  return [
    'BEGIN:VTIMEZONE',
    `TZID:${zone}`,
    ...block(list.length > 0 && list[0].to < first, '19700101T000000', first, first),
    // DTSTART is the local time just before the change.
    ...list.flatMap((change) => block(change.to > change.from, stamp(change.time + change.from), change.from, change.to)),
    'END:VTIMEZONE',
  ];
}

module.exports = { DAY, isZone, toUtc, stamp, timezoneLines };
