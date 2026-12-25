'use strict';

// The real function and the real @zcatalyst packages, in front of test/fake-datastore.js.

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const ICAL = require('ical.js');
const { startFeed } = require('./fake-catalyst');
const { tablesFromReadme } = require('./fake-datastore');

let app;
let logged;
test.beforeEach(async (t) => {
  logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args));
  app = await startFeed();
});
test.afterEach(() => app.stop());

const soon = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const MEETING = { title: 'Meeting', start: `${soon(7)}T18:00`, end: `${soon(7)}T19:30`, timeZone: 'Europe/Berlin', place: 'Room 2', details: 'Bring tea', link: 'https://example.com/' };
const read = (text) => new ICAL.Component(ICAL.parse(text)).getAllSubcomponents('vevent').map((component) => new ICAL.Event(component));
const summaries = (answer) => read(answer.text).map((e) => e.summary);

test('create, change, cancel, bring back: always one event with one UID', async () => {
  const { feedPath } = await app.newFeed();
  const seen = [];
  const look = async () => {
    const [event, ...others] = read((await app.feed(feedPath)).text);
    assert.equal(others.length, 0);
    seen.push([event.uid, event.sequence, event.summary, event.component.getFirstPropertyValue('status')]);
  };
  const created = await app.edit('PUT', '/events/meeting', MEETING);
  assert.equal(created.status, 201);
  assert.deepEqual({ ...created.body.event, savedAt: 0 }, { id: 'meeting', revision: 1, ...MEETING, cancelled: false, savedAt: 0 });
  await look();
  assert.equal((await app.edit('PUT', '/events/meeting', { ...MEETING, title: 'Moved', revision: 1 })).status, 200);
  await look();
  const cancelled = await app.edit('POST', '/events/meeting/cancel', { revision: 2 });
  assert.equal(cancelled.body.event.cancelled, true);
  await look();
  assert.equal((await app.edit('PUT', '/events/meeting', { ...MEETING, title: 'Moved', revision: 3 })).body.event.cancelled, false);
  await look();
  const uid = 'meeting@calendar.example.com';
  assert.deepEqual(seen, [[uid, 0, 'Meeting', 'CONFIRMED'], [uid, 1, 'Moved', 'CONFIRMED'], [uid, 2, 'Moved', 'CANCELLED'], [uid, 3, 'Moved', 'CONFIRMED']]);
  const { events } = (await app.edit('GET', '/events')).body;
  assert.deepEqual(events.map((e) => [e.id, e.revision]), [['meeting', 4]]);
});

test('the feed: content type, ETag and 304', async () => {
  const { feedPath } = await app.newFeed();
  await app.edit('PUT', '/events/meeting', MEETING);
  const first = await app.feed(feedPath);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(first.headers.get('cache-control'), 'private, no-cache');
  assert.equal(first.headers.get('x-robots-tag'), 'noindex');
  const etag = first.headers.get('etag');
  assert.match(etag, /^"[0-9a-f]{32}"$/);
  await new Promise((resolve) => setTimeout(resolve, 1100)); // A clock in the text would show now.
  for (const sent of [etag, `W/${etag}`, `"other", ${etag}`]) {
    const again = await app.feed(feedPath, { 'if-none-match': sent });
    assert.equal(again.status, 304, sent);
    assert.equal(again.text, '');
    assert.equal(again.headers.get('etag'), etag);
  }
  assert.equal((await app.feed(feedPath, { 'if-none-match': '"other"' })).status, 200);
  await app.edit('PUT', '/events/meeting', { ...MEETING, place: 'Room 3', revision: 1 });
  const changed = await app.feed(feedPath, { 'if-none-match': etag });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), etag);
});

test('a replaced address stops at once, the new one works, other links are not touched', async () => {
  await app.edit('PUT', '/events/meeting', MEETING);
  const team = await app.newFeed('Team');
  const board = await app.newFeed('Board');
  const etag = (await app.feed(team.feedPath)).headers.get('etag');
  const replaced = await app.edit('POST', `/links/${team.link.id}/replace`, { revision: 1 });
  assert.equal(replaced.status, 200);
  assert.notEqual(replaced.body.feedPath, team.feedPath);
  const old = await app.feed(team.feedPath, { 'if-none-match': etag });
  assert.equal(old.status, 404, 'also with a valid ETag');
  assert.equal((await app.feed(replaced.body.feedPath)).status, 200);
  assert.equal((await app.feed(board.feedPath)).status, 200);

  const revoked = await app.edit('POST', `/links/${team.link.id}/revoke`, { revision: 2 });
  assert.equal(revoked.body.feedPath, undefined);
  assert.equal(revoked.body.link.active, false);
  const ended = await app.feed(replaced.body.feedPath);
  const unknown = await app.feed(`/server/calendar_feed/feeds/${'A'.repeat(43)}.ics`);
  assert.deepEqual([ended.status, ended.text], [404, unknown.text], 'the same as for an address that never existed');
  assert.equal(old.text, unknown.text);
  const { links } = (await app.edit('GET', '/links')).body;
  assert.deepEqual(links.map((l) => [l.label, l.active]).sort(), [['Board', true], ['Team', false]]);
});

test('tokens are long, stored as a hash only, and never logged or listed', async () => {
  const { feedPath } = await app.newFeed();
  const token = /feeds\/([A-Za-z0-9_-]{43})\.ics$/.exec(feedPath)[1];
  assert.ok(!JSON.stringify(app.fake.rows).includes(token));
  assert.ok(!app.fake.calls.some((call) => String(call.body).includes(token)));
  assert.ok(!JSON.stringify((await app.edit('GET', '/links')).body).includes(token));
  app.fake.intercept = () => ({ status: 500, body: { data: { error_code: 'X', message: 'internal detail' } } });
  const failed = await app.feed(feedPath);
  assert.equal(failed.status, 500);
  assert.ok(!failed.text.includes('internal detail'));
  assert.equal(logged.length, 1);
  assert.deepEqual(Object.keys(logged[0][1]), ['statusCode', 'code', 'message']);
  assert.ok(!JSON.stringify(logged).includes(token));
});

test('a token in other letters, or a hash, is not a token', async () => {
  const { feedPath } = await app.newFeed();
  const token = /feeds\/(.{43})\.ics$/.exec(feedPath)[1];
  const swapped = [...token].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join('');
  for (const file of [`${swapped}.ics`, `${app.fake.rows.FeedLinks[0].token_hash}.ics`, token, `${token}.ics/x`, `${token}'.ics`, '.ics']) {
    assert.equal((await app.feed(`/server/calendar_feed/feeds/${file}`)).status, 404, file);
  }
});

test('without the editor key nothing can be read or changed', async () => {
  const routes = [['GET', '/events'], ['PUT', '/events/a', MEETING], ['POST', '/events/a/cancel', { revision: 1 }], ['GET', '/links'],
    ['POST', '/links', { label: 'x' }], ['POST', '/links/a/replace', { revision: 1 }], ['POST', '/links/a/revoke', { revision: 1 }]];
  const allClosed = async (key) => {
    for (const [method, route, body] of routes) assert.equal((await app.edit(method, route, body, key)).status, 401, `${method} ${route}`);
  };
  await allClosed(null);
  await allClosed('wrong');
  delete process.env.EDITOR_KEY;
  await allClosed('');
  await allClosed('undefined');
  assert.equal(app.fake.calls.length, 0);
});

test('20 editors at the same moment: one wins, the others are told', async () => {
  for (let round = 0; round < 5; round++) {
    const route = `/events/race-${round}`;
    const created = await Promise.all(Array.from({ length: 20 }, (_, i) => app.edit('PUT', route, { ...MEETING, title: `T${i}` })));
    assert.deepEqual(created.map((a) => a.status).sort(), [201, ...Array(19).fill(409)]);
    const winner = created.find((a) => a.status === 201).body.event;
    for (const loser of created.filter((a) => a.status === 409)) assert.equal(loser.body.event.title, winner.title);
    const changed = await Promise.all(Array.from({ length: 20 }, (_, i) => app.edit('PUT', route, { ...MEETING, title: `U${i}`, revision: 1 })));
    assert.equal(changed.filter((a) => a.status === 200).length, 1);
    assert.equal(app.fake.rows.EventRevisions.filter((r) => r.event_id === `race-${round}`).length, 2);
  }
});

test('a link that is replaced and ended at the same moment: one of them happens', async () => {
  for (let round = 0; round < 10; round++) {
    const { link } = await app.newFeed();
    const answers = await Promise.all(['replace', 'revoke', 'replace'].map((action) => app.edit('POST', `/links/${link.id}/${action}`, { revision: 1 })));
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409, 409]);
    const paths = answers.map((a) => a.body.feedPath).filter(Boolean);
    const listed = (await app.edit('GET', '/links')).body.links.find((l) => l.id === link.id);
    assert.equal(paths.length, listed.active ? 1 : 0);
    if (paths[0]) assert.equal((await app.feed(paths[0])).status, 200);
  }
});

test('old and missing revisions are refused, repeats are not', async () => {
  await app.edit('PUT', '/events/a', MEETING);
  assert.equal((await app.edit('PUT', '/events/a', MEETING)).status, 200, 'the same again');
  assert.equal(app.fake.rows.EventRevisions.length, 1);
  const conflict = await app.edit('PUT', '/events/a', { ...MEETING, title: 'Other' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.event.revision, 1);
  assert.equal((await app.edit('PUT', '/events/a', { ...MEETING, title: 'Two', revision: 1 })).status, 200);
  assert.equal((await app.edit('PUT', '/events/a', { ...MEETING, title: 'Late', revision: 1 })).status, 409);
  assert.equal((await app.edit('PUT', '/events/a', { ...MEETING, title: 'Early', revision: 3 })).status, 409);
  assert.equal((await app.edit('POST', '/events/a/cancel', { revision: 1 })).status, 409);
  assert.equal((await app.edit('POST', '/events/a/cancel', { revision: 2 })).status, 200);
  assert.equal((await app.edit('POST', '/events/a/cancel', { revision: 2 })).status, 200, 'cancelled already');
  assert.equal(app.fake.rows.EventRevisions.length, 3);
  assert.equal((await app.edit('PUT', '/events/new', { ...MEETING, revision: 1 })).status, 409);
  assert.equal((await app.edit('POST', '/events/new/cancel', { revision: 1 })).status, 404);
  assert.equal((await app.edit('POST', '/links/none/replace', { revision: 1 })).status, 404);
});

test('writes that the SDK sends twice are recognised as our own', async () => {
  let sent = 0;
  app.fake.intercept = (call) => (call.method === 'POST' && call.path.endsWith('/row') && ++sent % 2 ? { after: { drop: true } } : null);
  assert.equal((await app.edit('PUT', '/events/a', MEETING)).status, 201);
  const created = await app.edit('POST', '/links', { label: 'Team' });
  assert.equal(created.status, 201);
  const replaced = await app.edit('POST', `/links/${created.body.link.id}/replace`, { revision: 1 });
  assert.equal(replaced.status, 200);
  assert.equal(sent, 6);
  assert.deepEqual(summaries(await app.feed(replaced.body.feedPath)), ['Meeting']);
});

test('bad input is refused with the name of the field', async () => {
  const days = { title: 'Days', firstDay: '2027-05-01' };
  const cases = [
    ['title', { ...MEETING, title: ' ' }], ['title', { ...MEETING, title: 'x'.repeat(201) }], ['title', { ...MEETING, title: 'a\nb' }], ['title', { ...MEETING, title: 5 }],
    ['title', { ...MEETING, title: '\ud83c' }], ['place', { ...MEETING, place: 'x'.repeat(201) }], ['details', { ...MEETING, details: 'x'.repeat(5001) }],
    ['details', { ...MEETING, details: 'a\u0007b' }],
    ['link', { ...MEETING, link: 'javascript:alert(1)' }], ['link', { ...MEETING, link: 'example.com' }], ['link', { ...MEETING, link: `https://example.com/${'é'.repeat(200)}` }],
    ['timeZone', { ...MEETING, timeZone: '+02:00' }], ['timeZone', { ...MEETING, timeZone: undefined }],
    ['start', { ...MEETING, start: '2027-02-30T10:00' }], ['start', { ...MEETING, start: '2027-03-01T10:00Z' }], ['start', { ...MEETING, start: '1999-03-01T10:00' }],
    ['start', { ...MEETING, start: '2027-03-28T02:30', end: '2027-03-28T04:00' }], ['end', { ...MEETING, end: MEETING.start }],
    ['firstDay', { ...days, firstDay: '2027-13-01' }], ['lastDay', { ...days, lastDay: '2027-04-30' }], ['firstDay', { ...MEETING, firstDay: '2027-05-01' }],
    ['revision', { ...MEETING, revision: '1' }], ['revision', { ...MEETING, revision: 0 }], [undefined, { ...MEETING, titel: 'x' }], [undefined, []], [undefined, 'null'], [undefined, '{'],
  ];
  for (const [field, body] of cases) {
    const answer = await app.edit('PUT', '/events/a', body);
    assert.equal(answer.status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(answer.body.field, field);
  }
  assert.equal((await app.edit('PUT', '/events/a', { ...MEETING, details: 'x'.repeat(70000) })).status, 413);
  for (const id of ['A', 'a_b', '-a', 'a'.repeat(37), "a'b", 'a%20b']) assert.equal((await app.edit('PUT', `/events/${id}`, MEETING)).status, 404, id);
  for (const [method, route] of [['DELETE', '/events/a'], ['GET', '/events/a'], ['POST', '/events'], ['GET', '/links/a/replace']]) assert.equal((await app.edit(method, route)).status, 405);
  for (const route of ['/links/a', '/events/a/revoke', '/links/a/cancel', '/']) assert.equal((await app.edit('POST', route, {})).status, 404);
  assert.equal(app.fake.calls.length, 0);
});

test('the longest texts fit their columns', async () => {
  const body = { ...MEETING, title: 'é'.repeat(200), place: 'p'.repeat(200), details: '🎉'.repeat(2500), link: `https://example.com/${'x'.repeat(235)}`, timeZone: 'America/Argentina/ComodRivadavia' };
  const id = 'x'.repeat(36);
  assert.equal((await app.edit('PUT', `/events/${id}`, body)).status, 201);
  const { feedPath } = await app.newFeed('l'.repeat(100));
  const [event] = read((await app.feed(feedPath)).text);
  assert.deepEqual([event.summary, event.location, event.description], [body.title, body.place, body.details]);
  assert.equal((await app.edit('GET', '/events')).body.events[0].link, body.link);
  assert.ok(`${id}:1000000`.length <= tablesFromReadme(path.join(__dirname, '..', 'README.md')).EventRevisions.revision_key.length);
});

test('old events leave the feed, and an old revision never comes back', async () => {
  const { feedPath } = await app.newFeed();
  const on = (days) => ({ title: `Day ${days}`, firstDay: soon(days) });
  await app.edit('PUT', '/events/old', on(-200));
  await app.edit('PUT', '/events/recent', on(-30));
  await app.edit('PUT', '/events/moved', on(5));
  await app.edit('PUT', '/events/moved', { ...on(-200), revision: 1 });
  assert.deepEqual(summaries(await app.feed(feedPath)), ['Day -30']);
  assert.equal((await app.edit('GET', '/events')).body.events.length, 3, 'editors still see them');
  process.env.FEED_PAST_DAYS = '1000';
  assert.equal(summaries(await app.feed(feedPath)).length, 3);
});

test('more rows than one query returns, with the newest revision on another page', async () => {
  const { feedPath } = await app.newFeed();
  await app.edit('PUT', '/events/first', MEETING);
  const { EventRevisions: rows } = app.fake.rows;
  for (let i = 0; i < 650; i++) rows.push({ ...rows[0], ROWID: String(BigInt(rows[0].ROWID) + BigInt(i + 1000)), event_id: `e${i}`, revision_key: `e${i}:1` });
  rows.push({ ...rows[0], ROWID: String(BigInt(rows[0].ROWID) + 5000n), revision_no: 2, revision_key: 'first:2', event_title: 'Newest' });
  const found = summaries(await app.feed(feedPath));
  assert.equal(found.length, 651);
  assert.equal(found.filter((s) => s === 'Newest').length, 1);
  for (let i = 0; i < 6000; i++) rows.push({ ...rows[0], ROWID: String(BigInt(rows[0].ROWID) + BigInt(i + 10000)), event_id: `f${i}`, revision_key: `f${i}:1` });
  assert.equal((await app.feed(feedPath)).status, 500, 'an error, not a calendar with missing events');
});

test('wrong settings and Catalyst limits', async () => {
  const { feedPath } = await app.newFeed();
  for (const [name, value] of [['CALENDAR_UID_DOMAIN', ''], ['CALENDAR_UID_DOMAIN', 'a b'], ['CALENDAR_NAME', ''], ['CALENDAR_NAME', 'a\nb'], ['FEED_PAST_DAYS', '-1']]) {
    const before = process.env[name];
    process.env[name] = value;
    assert.equal((await app.feed(feedPath)).status, 500, name);
    if (before === undefined) delete process.env[name]; else process.env[name] = before;
  }
  app.fake.intercept = () => ({ status: 429, body: { data: { error_code: 'TOO_MANY_REQUESTS', message: 'Concurrency limit' } } });
  const busy = await app.feed(feedPath);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get('retry-after'), '3');
});

test('every SDK call runs with the admin scope that was chosen, and nothing is updated or deleted', async () => {
  const { feedPath, link } = await app.newFeed();
  await app.edit('PUT', '/events/a', MEETING);
  await app.edit('PUT', '/events/a', { ...MEETING, title: 'B', revision: 1 });
  await app.edit('POST', `/links/${link.id}/revoke`, { revision: 1 });
  await app.feed(feedPath);
  assert.ok(app.fake.calls.length > 8);
  for (const call of app.fake.calls) {
    assert.equal(call.headers['x-catalyst-user'], 'admin');
    assert.equal(call.method, 'POST');
    if (call.path.endsWith('/query')) assert.match(JSON.parse(call.body).query, /^SELECT /);
  }
});

test('rules about the repo', () => {
  const root = path.join(__dirname, '..');
  const text = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
  const { dependencies } = JSON.parse(text('functions/calendar_feed/package.json'));
  for (const [name, version] of Object.entries(dependencies)) {
    assert.match(version, /^1\.\d+\.\d+$/, name);
    assert.equal(JSON.parse(text('functions/calendar_feed/node_modules', name, 'package.json')).version, version, name);
  }
  const code = text('functions/calendar_feed/lib/catalyst.js');
  assert.match(code, /zcAuth\.init\(req, \{ scope: 'admin' \}\)/);
  assert.match(code, /new Datastore\(app\)/);
  assert.doesNotMatch(code, /new Datastore\(\)/);
  assert.match(text('functions/calendar_feed/index.js'), /console\.error\('calendar_feed failed', \{ statusCode: \S+, code: \S+, message: \S+ \}\);/);
  assert.doesNotMatch(text('client/main.js'), /innerHTML|insertAdjacentHTML|outerHTML/);
  const unique = Object.entries(tablesFromReadme(path.join(root, 'README.md')))
    .flatMap(([table, columns]) => Object.entries(columns).filter(([, c]) => c.unique).map(([name]) => `${table}.${name}`));
  assert.deepEqual(unique, ['EventRevisions.revision_key', 'FeedLinks.link_key', 'FeedLinks.token_hash']);
});
