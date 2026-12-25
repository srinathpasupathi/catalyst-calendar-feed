'use strict';

const crypto = require('node:crypto');
const calendar = require('./lib/calendar');
const { connect } = require('./lib/catalyst');
const { ApiError } = require('./lib/errors');
const { readEvent, readRevision, readOnlyRevision, readLabel } = require('./lib/input');

const MAX_BODY_BYTES = 64 * 1024;
const FEED_PATH = '/server/calendar_feed/feeds/';

module.exports = async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname.replace(/\/+$/, '');
    if (path.startsWith('/feeds/')) await sendFeed(req, res, path.slice('/feeds/'.length));
    else sendJson(res, ...await editorRoute(req, path));
  } catch (error) {
    if (error instanceof ApiError) return sendJson(res, error.status, { error: { code: error.code, message: error.message }, ...error.extra });
    // The SDK rejects with plain objects. Log chosen fields only: the whole error can
    // hold request headers. Never log the path, because a feed address is a secret.
    console.error('calendar_feed failed', { statusCode: error?.statusCode, code: error?.code, message: error?.message });
    // Catalyst limits how many calls run at once, also for calls made by a function.
    if (error?.statusCode === 429) return sendJson(res, 429, { error: { code: 'busy', message: 'Too much at once. Try again in a few seconds.' } });
    sendJson(res, 500, { error: { code: 'internal', message: 'The request failed. Try again.' } });
  }
};

function settings() {
  const { CALENDAR_NAME: name, CALENDAR_UID_DOMAIN: uidDomain, FEED_PAST_DAYS: past = '90' } = process.env;
  if (!name || /\p{Cc}/u.test(name)) throw new Error('CALENDAR_NAME must be one line of text.');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(uidDomain || '')) throw new Error('CALENDAR_UID_DOMAIN must be a domain name.');
  if (!/^\d{1,4}$/.test(past)) throw new Error('FEED_PAST_DAYS must be a whole number.');
  return { name, uidDomain, pastDays: Number(past) };
}

/** The only public route. The long random token in the address is the access check. */
async function sendFeed(req, res, file) {
  const token = /^([A-Za-z0-9_-]{43})\.ics$/.exec(file)?.[1];
  if (!token) throw new ApiError(404, 'not_found', 'There is no calendar at this address.');
  allow(req, 'GET');
  const { body, etag } = await calendar.readFeed(token, await connect(req), settings());
  const headers = {
    etag,
    // Ask again each time, and keep no copy in shared caches: those would keep a
    // feed alive after its link was replaced.
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex',
  };
  const known = (req.headers['if-none-match'] || '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
  if (known.includes(etag)) return res.writeHead(304, headers).end();
  res.writeHead(200, {
    ...headers,
    'content-type': 'text/calendar; charset=utf-8',
    'content-disposition': 'inline; filename="calendar.ics"',
    'content-length': body.length,
  });
  res.end(body);
}

async function editorRoute(req, path) {
  const [, kind, id, action] = /^\/(events|links)(?:\/([a-z0-9][a-z0-9-]{0,35})(?:\/(cancel|replace|revoke))?)?$/.exec(path) || [];
  const wrongAction = kind === 'events' ? ['replace', 'revoke'].includes(action) : action === 'cancel' || (id && !action);
  if (!kind || wrongAction) throw new ApiError(404, 'no_route', 'Unknown path.');
  requireKey(req);

  if (!id) {
    allow(req, 'GET', ...(kind === 'links' ? ['POST'] : []));
    if (req.method === 'POST') {
      const label = readLabel(await readJson(req));
      return [201, withFeedPath(await calendar.createLink(label, await connect(req)))];
    }
    const store = await connect(req);
    return [200, kind === 'events' ? { events: await calendar.listEvents(store) } : { links: await calendar.listLinks(store) }];
  }
  allow(req, action ? 'POST' : 'PUT');
  const body = await readJson(req);
  if (kind === 'links') {
    return [200, withFeedPath(await calendar.changeLink(id, readOnlyRevision(body), action === 'replace', await connect(req)))];
  }
  const { status, event } = action
    ? await calendar.cancelEvent(id, readOnlyRevision(body), await connect(req))
    : await calendar.saveEvent(id, readEvent(body), readRevision(body), await connect(req));
  return [status, { event }];
}

const withFeedPath = ({ link, token }) => (token ? { link, feedPath: `${FEED_PATH}${token}.ics` } : { link });

function allow(req, ...methods) {
  if (!methods.includes(req.method)) throw new ApiError(405, 'method_not_allowed', `Use ${methods.join(' or ')}.`);
}

function requireKey(req) {
  const digest = (value) => crypto.createHash('sha256').update(value).digest();
  const given = req.headers['x-editor-key'];
  const expected = process.env.EDITOR_KEY;
  // An unset key closes the editor routes. It never opens them.
  if (typeof given !== 'string' || !expected || !crypto.timingSafeEqual(digest(given), digest(expected))) {
    throw new ApiError(401, 'unauthorized', 'The editor key is missing or wrong.');
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk); // Read on without keeping it, so the caller gets the answer.
  }
  if (size > MAX_BODY_BYTES) throw new ApiError(413, 'too_large', 'The body must be 64 KB or smaller.');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json', 'The body must be valid JSON.');
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(status === 429 ? { 'retry-after': '3' } : {}),
  });
  res.end(JSON.stringify(body));
}
