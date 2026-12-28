const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const axios = require('axios');
const nightscoutSource = require('../lib/sources/nightscout');

const ROWS = { entries: [{ sgv: 100 }], treatments: [{ carbs: 10 }], devicestatus: [{ device: 'synthetic' }], profiles: [{ _id: 'p' }] };
const PATHS = { entries: '/api/v1/entries', treatments: '/api/v1/treatments', devicestatus: '/api/v1/devicestatus', profiles: '/api/v1/profile' };

// A followed Nightscout on loopback where `broken` does not answer properly.
async function read (t, broken, how) {
  const server = http.createServer((req, res) => {
    const kind = Object.keys(PATHS).find(k => req.url.startsWith(PATHS[k]));
    if (kind !== broken) return res.end(JSON.stringify(ROWS[kind]));
    if (how === 'fails') { res.statusCode = 500; return res.end('{}'); }
    if (how === 'is silent') return;
    res.write('[');
    const drip = setInterval(() => res.write(' '), 20);
    res.on('close', () => clearInterval(drip));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const errors = [];
  const log = { debug () {}, warn () {}, error (message) { errors.push(message); } };
  t.after(() => { server.closeAllConnections(); server.close(); });
  const source = nightscoutSource({ url: `http://127.0.0.1:${server.address().port}`, apiSecret: '' }, axios, log);
  return { batch: source.transformGlucose(await source.dataFromSesssion({ readable: true }, null)), errors };
}

function shortLimit (t) {
  const timeout = AbortSignal.timeout;
  const asked = [];
  t.mock.method(AbortSignal, 'timeout', ms => { asked.push(ms); return timeout.call(AbortSignal, 300); });
  return asked;
}

for (const kind of ['treatments', 'devicestatus', 'profiles']) {
  for (const how of ['fails', 'is silent', 'trickles']) {
    test(`readings arrive when ${kind} ${how} at the source`, { timeout: 5000 }, async t => {
      const asked = shortLimit(t);
      const { batch, errors } = await read(t, kind, how);
      assert.deepEqual(batch, { ...ROWS, [kind]: [] });
      assert.equal(errors.length, 1);
      assert.match(errors[0], new RegExp(kind));
      assert.ok(asked.length >= 4 && asked.every(ms => ms === 60000), 'every request ends after a minute in all');
    });
  }
}

for (const how of ['fails', 'is silent', 'trickles']) {
  test(`the poll fails when the readings request ${how}`, { timeout: 5000 }, async t => {
    shortLimit(t);
    await assert.rejects(read(t, 'entries', how));
  });
}
