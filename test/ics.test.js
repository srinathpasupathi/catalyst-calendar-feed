'use strict';

// The iCalendar text, read back with ical.js, a parser that shares no code with this repo.

const test = require('node:test');
const assert = require('node:assert/strict');
const ICAL = require('ical.js');
const { buildCalendar, fold } = require('../functions/calendar_feed/lib/ics');
const { toUtc, isZone } = require('../functions/calendar_feed/lib/timezone');

const SAVED = Date.parse('2027-01-02T03:04:05.678Z');
const event = (values) => ({
  id: 'one', revision: 1, savedAt: SAVED, cancelled: false, title: 'Title', allDay: false,
  start: '2027-06-01T09:00', end: '2027-06-01T10:00', timeZone: 'UTC', place: '', details: '', link: '', ...values,
});
const build = (...events) => buildCalendar(events, { name: 'Example, Club', uidDomain: 'calendar.example.com' });

/** Parses the text, using only the time zones that the text itself defines. */
function parse(text) {
  const calendar = new ICAL.Component(ICAL.parse(text));
  ICAL.TimezoneService.reset();
  for (const zone of calendar.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(new ICAL.Timezone(zone));
  return { calendar, events: calendar.getAllSubcomponents('vevent').map((component) => new ICAL.Event(component)) };
}
const iso = (time) => new Date(time.toUnixTime() * 1000).toISOString().slice(0, 16);

test('an event comes back from the parser with every field', () => {
  const title = 'Tea; cake, and \\n more \\ "quotes": 100%';
  const details = 'Line one\nLine two, with; signs\n\n\tEnd \\';
  const { calendar, events: [e] } = parse(build(event({ title, details, place: 'Room 2, "Annex"; left', link: 'https://example.com/a?b=1,2;3&c=%C3%A9', revision: 4 })));
  assert.equal(e.summary, title);
  assert.equal(e.description, details);
  assert.equal(e.location, 'Room 2, "Annex"; left');
  assert.equal(e.component.getFirstPropertyValue('url'), 'https://example.com/a?b=1,2;3&c=%C3%A9');
  assert.equal(e.uid, 'one@calendar.example.com');
  assert.equal(e.sequence, 3);
  assert.equal(e.component.getFirstPropertyValue('status'), 'CONFIRMED');
  assert.equal(e.component.getFirstPropertyValue('dtstamp').toString(), '2027-01-02T03:04:05Z');
  assert.equal(e.component.getFirstPropertyValue('last-modified').toString(), '2027-01-02T03:04:05Z');
  assert.equal(calendar.getFirstPropertyValue('version'), '2.0');
  assert.ok(calendar.getFirstPropertyValue('prodid'));
  assert.equal(calendar.getFirstPropertyValue('method'), 'PUBLISH');
  // The parser does not know the type of this property, so it leaves the text escaped.
  assert.equal(calendar.getFirstPropertyValue('x-wr-calname'), 'Example\\, Club');
});

test('lines end with CRLF and have at most 75 bytes, and no character is cut', () => {
  const title = 'Größe 🎉👩‍👩‍👧 会議のお知らせ हिन्दी '.repeat(6).trim();
  const text = build(event({ title, details: `${'é'.repeat(300)}\n${'x'.repeat(300)}` }));
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.doesNotMatch(text.replaceAll('\r\n', ''), /[\r\n]/);
  const lines = text.split('\r\n');
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line) <= 75, `${Buffer.byteLength(line)} bytes`);
    assert.ok(line.isWellFormed(), 'half a character');
  }
  assert.ok(lines.some((line) => Buffer.byteLength(line) === 75));
  const { events: [e] } = parse(text);
  assert.equal(e.summary, title);
  assert.equal(e.description, `${'é'.repeat(300)}\n${'x'.repeat(300)}`);
});

test('folding at the exact limit', () => {
  assert.equal(fold('a'.repeat(75)), 'a'.repeat(75));
  assert.equal(fold('a'.repeat(76)), `${'a'.repeat(75)}\r\n a`);
  assert.equal(fold('a'.repeat(150)), `${'a'.repeat(75)}\r\n ${'a'.repeat(74)}\r\n a`);
  assert.equal(fold(`${'a'.repeat(74)}é`), `${'a'.repeat(74)}\r\n é`);
  assert.equal(fold(`${'a'.repeat(72)}🎉`), `${'a'.repeat(72)}\r\n 🎉`);
});

test('text cannot add lines of its own', () => {
  const { calendar, events } = parse(build(event({ title: 'x\r\nEND:VEVENT\r\nBEGIN:VEVENT', details: 'a\rb\nATTENDEE:c' })));
  assert.equal(events.length, 1);
  assert.equal(events[0].component.getFirstProperty('attendee'), null);
  assert.equal(events[0].description, 'a\nb\nATTENDEE:c');
  assert.equal(calendar.getAllSubcomponents('vevent').length, 1);
});

test('a cancelled event stays, with its UID and a higher SEQUENCE', () => {
  const [before, after] = [event(), event({ revision: 2, cancelled: true })].map((e) => parse(build(e)).events[0]);
  assert.equal(after.uid, before.uid);
  assert.ok(after.sequence > before.sequence);
  assert.equal(after.component.getFirstPropertyValue('status'), 'CANCELLED');
  assert.equal(after.startDate.toString(), before.startDate.toString());
});

test('whole days have dates only, and the end is the day after', () => {
  const { events: [one, leap] } = parse(build(
    event({ allDay: true, start: '2027-12-31', end: '2027-12-31', timeZone: '' }),
    event({ id: 'two', allDay: true, start: '2028-02-28', end: '2028-02-29', timeZone: '' }),
  ));
  assert.equal(one.startDate.isDate, true);
  assert.deepEqual([one.startDate.toString(), one.endDate.toString()], ['2027-12-31', '2028-01-01']);
  assert.deepEqual([leap.startDate.toString(), leap.endDate.toString()], ['2028-02-28', '2028-03-01']);
});

test('the same local time before and after a daylight saving change', () => {
  // [zone, day before, day after, UTC before, UTC after]. The UTC times are written by hand.
  const cases = [
    ['Europe/Berlin', '2027-03-27', '2027-03-29', '2027-03-27T08:00', '2027-03-29T07:00'],
    ['Europe/Berlin', '2027-10-30', '2027-11-01', '2027-10-30T07:00', '2027-11-01T08:00'],
    ['America/New_York', '2027-03-13', '2027-03-15', '2027-03-13T14:00', '2027-03-15T13:00'],
    ['Australia/Sydney', '2027-04-03', '2027-04-05', '2027-04-02T22:00', '2027-04-04T23:00'],
    ['Australia/Lord_Howe', '2027-04-03', '2027-04-05', '2027-04-02T22:00', '2027-04-04T22:30'],
    ['Asia/Kolkata', '2027-03-27', '2027-10-31', '2027-03-27T03:30', '2027-10-31T03:30'],
    ['America/St_Johns', '2027-03-13', '2027-03-15', '2027-03-13T12:30', '2027-03-15T11:30'],
  ];
  for (const [timeZone, before, after, utcBefore, utcAfter] of cases) {
    const { calendar, events } = parse(build(
      event({ timeZone, start: `${before}T09:00`, end: `${before}T10:00` }),
      event({ id: 'two', timeZone, start: `${after}T09:00`, end: `${after}T10:00` }),
    ));
    assert.deepEqual(events.map((e) => iso(e.startDate)), [utcBefore, utcAfter], timeZone);
    assert.deepEqual(events.map((e) => e.startDate.hour), [9, 9], timeZone);
    assert.equal(calendar.getAllSubcomponents('vtimezone').length, 1, 'one definition for each zone');
  }
});

test('an event that lasts over the change is an hour shorter or longer', () => {
  const night = (start, end) => {
    const { events: [e] } = parse(build(event({ timeZone: 'Europe/Berlin', start, end })));
    return (e.endDate.toUnixTime() - e.startDate.toUnixTime()) / 3600;
  };
  assert.equal(night('2027-03-27T22:00', '2027-03-28T06:00'), 7);
  assert.equal(night('2027-10-30T22:00', '2027-10-31T06:00'), 9);
});

test('a change of the clock starts at the local time before it, as RFC 5545 wants', () => {
  const text = build(event({ timeZone: 'Europe/Berlin', start: '2027-03-27T09:00', end: '2027-11-02T10:00' }));
  assert.ok(text.includes('BEGIN:DAYLIGHT\r\nDTSTART:20270328T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nEND:DAYLIGHT\r\n'));
  assert.ok(text.includes('BEGIN:STANDARD\r\nDTSTART:20271031T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nEND:STANDARD\r\n'));
});

test('the VTIMEZONE agrees with Node.js through the year, in many zones', () => {
  const zones = ['Europe/London', 'Europe/Dublin', 'America/Sao_Paulo', 'America/Santiago', 'Africa/Casablanca', 'Asia/Kathmandu', 'Pacific/Chatham', 'Pacific/Apia', 'America/Argentina/Buenos_Aires'];
  for (const timeZone of zones) {
    const days = Array.from({ length: 52 }, (_, week) => new Date(Date.UTC(2027, 0, 3 + week * 7)).toISOString().slice(0, 10));
    const events = days.map((day, i) => event({ id: `e${i}`, timeZone, start: `${day}T12:00`, end: `${day}T13:00` }));
    const parsed = parse(build(...events)).events;
    assert.deepEqual(parsed.map((e) => iso(e.startDate)), days.map((day) => new Date(toUtc(timeZone, `${day}T12:00`)).toISOString().slice(0, 16)), timeZone);
  }
});

test('local times that do not exist, or exist twice', () => {
  assert.equal(toUtc('Europe/Berlin', '2027-03-28T02:30'), null);
  assert.equal(new Date(toUtc('Europe/Berlin', '2027-03-28T03:00')).toISOString(), '2027-03-28T01:00:00.000Z');
  assert.equal(new Date(toUtc('Europe/Berlin', '2027-10-31T02:30')).toISOString(), '2027-10-31T00:30:00.000Z', 'the first one');
  assert.equal(toUtc('America/New_York', '2027-03-14T02:30'), null);
});

test('time zone names', () => {
  for (const name of ['UTC', 'Europe/Berlin', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires', 'America/Port-au-Prince']) assert.ok(isZone(name), name);
  for (const name of ['+02:00', 'GMT+2', 'CET', 'europe/berlin', 'Europe/Nowhere', 'Europe/Berlin\r\nX:1', '', null, 5]) assert.ok(!isZone(name), String(name));
});

test('the order of the input does not change the text', () => {
  const events = [event(), event({ id: 'two' }), event({ id: 'three', timeZone: 'Europe/Berlin' }), event({ id: 'four', timeZone: 'Asia/Tokyo' })];
  assert.equal(build(...events), build(...events.toReversed()));
});

test('an empty calendar can be parsed', () => {
  assert.equal(parse(build()).events.length, 0);
});
