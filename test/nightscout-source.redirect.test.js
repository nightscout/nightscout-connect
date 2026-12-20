const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const axios = require('axios');

const nightscoutSource = require('../lib/sources/nightscout');

const quiet = { debug () {}, info () {}, warn () {}, error () {}, log () {} };

function listen (server, host) {
  return new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
}

// A source site whose subject list redirects, either to another host
// (`localhost`, a different origin) or to another path on itself. Whatever
// answers the redirected request records the API-SECRET header it receives.
async function redirectLab (where) {
  const seen = [];
  function answer (req, res) {
    seen.push(req.headers['api-secret'] || null);
    res.setHeader('content-type', 'application/json');
    res.end('[]');
  }
  const target = http.createServer(answer);
  const targetPort = await listen(target, 'localhost');
  const source = http.createServer((req, res) => {
    if (req.url.startsWith('/api/v1/verifyauth')) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ status: 200, message: { canRead: false } }));
    }
    if (req.url.startsWith('/moved/')) return answer(req, res);
    res.statusCode = 302;
    res.setHeader('location', where === 'same origin'
      ? `/moved${req.url}`
      : `http://localhost:${targetPort}${req.url}`);
    res.end();
  });
  const sourcePort = await listen(source, '127.0.0.1');
  return {
    seen,
    url: `http://127.0.0.1:${sourcePort}`,
    close () { source.close(); target.close(); }
  };
}

async function signIn (url) {
  const source = nightscoutSource({ url, apiSecret: 'synthetic-secret' }, axios, quiet);
  await source.authFromCredentials().catch(() => {});
}

test('Nightscout source does not send API-SECRET to another host on a redirect', async () => {
  const lab = await redirectLab('another host');
  try {
    await signIn(lab.url);
    assert.ok(lab.seen.length > 0, 'the redirect target was reached');
    assert.deepEqual(lab.seen.filter(Boolean), []);
  } finally {
    lab.close();
  }
});

test('Nightscout source keeps API-SECRET on a redirect within the same site', async () => {
  const lab = await redirectLab('same origin');
  try {
    await signIn(lab.url);
    assert.ok(lab.seen.length > 0, 'the redirect target was reached');
    assert.ok(lab.seen.every(Boolean), 'every same-origin request carried API-SECRET');
  } finally {
    lab.close();
  }
});

test('Nightscout source requests carry a bounded timeout', () => {
  let defaults;
  nightscoutSource({ url: 'https://source.example', apiSecret: 'synthetic-secret' }, {
    create (options) { defaults = options; return {}; }
  }, quiet);
  assert.equal(defaults.timeout, 30000);
});
