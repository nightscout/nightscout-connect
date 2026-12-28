const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const axios = require('axios');
const nightscoutSource = require('../lib/sources/nightscout');

const ROWS = { entries: [{ sgv: 100 }], treatments: [{ carbs: 10 }], devicestatus: [{ device: 'synthetic' }], profiles: [{ _id: 'p' }] };
const PATHS = { entries: '/api/v1/entries', treatments: '/api/v1/treatments', devicestatus: '/api/v1/devicestatus', profiles: '/api/v1/profile' };

// A followed Nightscout on loopback where `broken` answers as `site.how` says.
async function follow (t, broken, how) {
  const site = { how, asked: 0, errors: [], warnings: [] };
  const server = http.createServer((req, res) => {
    const kind = Object.keys(PATHS).find(k => req.url.startsWith(PATHS[k]));
    const rows = JSON.stringify(ROWS[kind]);
    if (kind !== broken) return res.end(rows);
    site.asked++;
    if (site.how === 'works') return res.end(rows);
    if (site.how === 'fails') { res.statusCode = 500; return res.end('{}'); }
    if (site.how === 'is silent') return;
    // Bytes keep coming; a slow answer is whole after 600 ms, a trickle never.
    const drip = setInterval(() => res.write(' '), 20);
    if (site.how === 'is slow') setTimeout(() => { clearInterval(drip); res.end(rows); }, 600);
    res.on('close', () => clearInterval(drip));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const log = { debug () {}, warn: message => site.warnings.push(message), error: message => site.errors.push(message) };
  const source = nightscoutSource({ url: `http://127.0.0.1:${server.address().port}`, apiSecret: '' }, axios, log);
  site.poll = async () => source.transformGlucose(await source.dataFromSesssion({ readable: true }, null));
  return site;
}

// The source's own limits, 200 times shorter: 5 minutes become 1.5 s.
function shortLimits (t) {
  const { timeout } = AbortSignal, { setTimeout } = global;
  t.mock.method(AbortSignal, 'timeout', ms => timeout.call(AbortSignal, ms / 200));
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => setTimeout(fn, ms === 45000 ? ms / 200 : ms, ...args));
}

for (const kind of ['treatments', 'devicestatus', 'profiles']) {
  for (const how of ['fails', 'is silent', 'trickles']) {
    test(`readings arrive when ${kind} ${how} at the source`, { timeout: 5000 }, async t => {
      shortLimits(t);
      const site = await follow(t, kind, how);
      const started = Date.now();
      assert.deepEqual(await site.poll(), { ...ROWS, [kind]: [] });
      assert.ok(Date.now() - started < 600, 'readings do not wait for the limit of the request');
    });
  }

  test(`${kind} that arrives slowly is copied by a later poll, and readings do not wait for it`, { timeout: 5000 }, async t => {
    shortLimits(t);
    const site = await follow(t, kind, 'is slow');
    let batch, polls = 0;
    do {
      const started = Date.now();
      batch = await site.poll();
      polls++;
      assert.deepEqual(batch.entries, ROWS.entries);
      assert.ok(Date.now() - started < 500, 'readings waited');
    } while (!batch[kind].length && polls < 10);
    assert.deepEqual(batch, ROWS);
    assert.ok(polls > 1);
    assert.equal(site.errors.length, 0);
  });
}

test('a trickling answer ends, and the collection is read again', { timeout: 8000 }, async t => {
  shortLimits(t);
  const site = await follow(t, 'treatments', 'trickles');
  for (let i = 0; i < 20 && !site.errors.length; i++) await site.poll();
  assert.match(site.errors[0], /treatments/);
  site.how = 'works';
  assert.deepEqual(await site.poll(), ROWS);
});

test('a collection that fails is logged when it starts and when it works again', async t => {
  const site = await follow(t, 'treatments', 'fails');
  for (const how of ['fails', 'fails', 'works', 'works', 'fails']) { site.how = how; await site.poll(); }
  assert.equal(site.errors.length, 2);
  assert.equal(site.warnings.length, 1);
  for (const line of [...site.errors, ...site.warnings]) assert.match(line, /treatments/);
});

test('readings that arrive slowly are copied', { timeout: 5000 }, async t => {
  shortLimits(t);
  assert.deepEqual(await (await follow(t, 'entries', 'is slow')).poll(), ROWS);
});

for (const how of ['fails', 'is silent', 'trickles']) {
  test(`the poll fails when the readings request ${how}`, { timeout: 5000 }, async t => {
    shortLimits(t);
    await assert.rejects((await follow(t, 'entries', how)).poll());
  });
}

test('the place a source site keeps for its own Glooko reading is not copied', async () => {
  const source = nightscoutSource({ url: 'http://127.0.0.1:1', apiSecret: '' }, axios, { debug () {} });
  const pump = { device: 'nightscout-connect-glooko', created_at: '2026-07-01T12:00:00.000Z' };
  const place = { device: 'nightscout-connect-glooko-sync', created_at: '2026-07-01T12:00:01.000Z' };
  assert.deepEqual(source.transformGlucose({ devicestatus: [place, pump, place] }).devicestatus, [pump]);
});
