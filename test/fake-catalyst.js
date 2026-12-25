'use strict';

// Starts the function over HTTP, with the real SDK in front of a fake Data Store.

const http = require('node:http');
const path = require('node:path');
const { installFakeHttps } = require('./fake-https');
const { createDatastore, tablesFromReadme } = require('./fake-datastore');

// The headers Catalyst adds to a request, with made-up values.
const CATALYST_HEADERS = {
  'x-zc-projectid': '1000',
  'x-zc-project-key': 'test-project-key',
  'x-zc-project-domain': 'test-project.example.test',
  'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': 'test-admin-token',
  'x-zc-user-type': 'user',
};
const EDITOR_KEY = 'editor'; // For tests and the preview only.

const pause = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 4));

function startCatalyst() {
  Object.assign(process.env, { EDITOR_KEY, CALENDAR_NAME: 'Example Club', CALENDAR_UID_DOMAIN: 'calendar.example.com' });
  delete process.env.FEED_PAST_DAYS;
  const datastore = createDatastore(tablesFromReadme(path.join(__dirname, '..', 'README.md')));
  const fake = { rows: datastore.rows, calls: [], intercept: null };
  fake.stop = installFakeHttps(async (call) => {
    fake.calls.push(call);
    await pause(); // Calls that belong to different requests overlap, as they do for real.
    const special = fake.intercept && await fake.intercept(call);
    if (special && !special.after) return special;
    const reply = datastore.respond(call);
    if (!reply) throw new Error(`Unexpected call: ${call.method} ${call.path}`);
    return special ? special.after : reply; // { after } does the work and then answers something else.
  });
  return fake;
}

/** Runs the function the way Catalyst does: over HTTP, with the Catalyst headers. */
async function startFeed() {
  const handler = require('../functions/calendar_feed/index');
  const fake = startCatalyst();
  const server = http.createServer((req, res) => {
    Object.assign(req.headers, CATALYST_HEADERS);
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const edit = async (method, route, body, key = EDITOR_KEY) => {
    const response = await fetch(url + route, {
      method, headers: key === null ? {} : { 'x-editor-key': key }, body: typeof body === 'string' ? body : body && JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  return {
    fake,
    edit,
    /** `feedPath` as the API returns it. */
    async feed(feedPath, headers = {}) {
      const response = await fetch(url + feedPath.replace('/server/calendar_feed', ''), { headers });
      return { status: response.status, headers: response.headers, text: Buffer.from(await response.arrayBuffer()).toString('utf8') };
    },
    async newFeed(label = 'Team') {
      const { body } = await edit('POST', '/links', { label });
      return body;
    },
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      fake.stop();
    },
  };
}

module.exports = { startCatalyst, startFeed, CATALYST_HEADERS, EDITOR_KEY };
