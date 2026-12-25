'use strict';

// Shows the page on this machine, with a fake Data Store that forgets everything at the end.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startCatalyst, CATALYST_HEADERS, EDITOR_KEY } = require('./fake-catalyst');
const handler = require('../functions/calendar_feed/index');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const FUNCTION = '/server/calendar_feed';

startCatalyst();
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith(`${FUNCTION}/`)) {
    req.url = req.url.slice(FUNCTION.length);
    Object.assign(req.headers, CATALYST_HEADERS);
    return handler(req, res);
  }
  if (pathname === '/') return res.writeHead(302, { location: '/app/index.html' }).end();
  const file = path.join(__dirname, '..', 'client', path.basename(pathname));
  if (!pathname.startsWith('/app/') || !TYPES[path.extname(file)] || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': `${TYPES[path.extname(file)]}; charset=utf-8` });
  res.end(fs.readFileSync(file));
});
server.listen(Number(process.env.PORT || 4175), '127.0.0.1', () => {
  console.log(`Preview: http://127.0.0.1:${server.address().port}/app/index.html (editor key: ${EDITOR_KEY})`);
});
