'use strict';

// Replaces https.request, so the real @zcatalyst packages run without a network.
// `respond({ method, host, path, query, headers, body })` returns or resolves to
// { status, body }, or { drop: true } for a dropped connection.

const https = require('node:https');
const { Readable, Writable } = require('node:stream');

function installFakeHttps(respond) {
  const original = https.request;
  https.request = (...args) => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
    const target = typeof args[0] === 'string' || args[0] instanceof URL ? new URL(args[0]) : null;
    const options = target ? { hostname: target.hostname, path: target.pathname + target.search, ...args[1] } : args[0];
    const headers = Object.fromEntries(Object.entries(options.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const chunks = [];
    const request = new Writable({
      autoDestroy: false, // the SDK drops a response whose request is destroyed
      write(chunk, encoding, done) { chunks.push(Buffer.from(chunk, encoding)); done(); },
      final(done) { done(); setImmediate(answer); },
    });
    request.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
    request.getHeader = (name) => headers[name.toLowerCase()];
    request.setTimeout = request.setNoDelay = request.setSocketKeepAlive = () => request;
    if (callback) request.once('response', callback);

    async function answer() {
      const url = new URL(options.path || '/', `https://${options.hostname || options.host}`);
      const reply = await respond({
        method: options.method, host: url.host, path: decodeURIComponent(url.pathname),
        query: Object.fromEntries(url.searchParams), headers, body: Buffer.concat(chunks),
      });
      if (reply.drop) return request.emit('error', Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
      const response = Readable.from([Buffer.isBuffer(reply.body) ? reply.body : Buffer.from(JSON.stringify(reply.body ?? {}))]);
      response.statusCode = reply.status || 200;
      response.headers = { 'content-type': 'application/json' };
      request.emit('response', response);
    }
    return request;
  };
  return () => { https.request = original; };
}

module.exports = { installFakeHttps };
