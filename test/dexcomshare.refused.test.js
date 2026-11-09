const assert = require('node:assert/strict');
const test = require('node:test');
const net = require('node:net');
const { inspect } = require('node:util');
const axios = require('axios');
const { interpret } = require('xstate');
const { SimulatedClock } = require('xstate/lib/SimulatedClock');
const builder = require('../lib/builder');
const dexcom = require('../lib/sources/dexcomshare');

const HOUR = 60 * 60 * 1000;
const common = { shareAccountName: 'synthetic-account', sharePassword: 'synthetic-password-marker', shareRegion: 'us' };

function transport(handler) {
  return { create: defaults => ({ post: (path, body, options) => handler({ path, body, options, defaults }) }) };
}

// Dexcom's answers, as axios rejects them.
function dexcomError(status, Code) {
  return Object.assign(new Error('Request failed with status code ' + status), {
    response: { status, headers: {}, data: Code ? { Code, Message: 'synthetic' } : '' }
  });
}

async function settle(clock) {
  // Flush actor messages, promise services, and zero-delay transitions.
  for (let i = 0; i < 15; i++) {
    clock.increment(0);
    await new Promise(setImmediate);
  }
}

// Run the real poller against a fake Share whose sign-in always fails with
// `failure`, for `hours` of simulated time, a minute at a time.
async function signIns(t, failure, hours, options) {
  const lines = [];
  for (const method of ['log', 'error', 'warn', 'debug']) {
    t.mock.method(console, method, (...args) => lines.push(inspect(args)));
  }
  let calls = 0;
  const config = dexcom.validate({ ...common, ...options }).config;
  const source = dexcom(config, transport(async ({ path }) => {
    if (path.endsWith('AuthenticatePublisherAccount')) calls++;
    throw failure();
  }));
  const make = builder({ output: async () => ({}) });
  source.generate_driver(make);
  const clock = new SimulatedClock();
  const actor = interpret(make(), { clock, logger: () => {} }).start();
  try {
    actor.send('START');
    await settle(clock);
    for (let minute = 0; minute < hours * 60; minute++) {
      clock.increment(60 * 1000);
      await settle(clock);
    }
    const cycle = actor.children.get('DexcomShare');
    const output = lines.join('\n');
    assert.doesNotMatch(output, /synthetic-password-marker/);
    return { calls, stopped: !cycle || cycle.state.done === true, output };
  } finally { actor.stop(); }
}

test('a refused password stops polling after three sign-ins', async t => {
  const result = await signIns(t, () => dexcomError(500, 'AccountPasswordInvalid'), 24);
  assert.equal(result.calls, 3);
  assert.equal(result.stopped, true);
  const stops = result.output.split('\n').filter(line => /polling stopped/.test(line));
  assert.equal(stops.length, 1);
  assert.match(stops[0], /refused the sign-in 3 times in a row \(AccountPasswordInvalid\)/);
});

test('CONNECT_SHARE_MAX_REFUSED_LOGINS sets how many refusals stop polling', async t => {
  const result = await signIns(t, () => dexcomError(500, 'SSO_AuthenticatePasswordInvalid'), 24,
    { shareMaxRefusedLogins: 1 });
  assert.equal(result.calls, 1);
  assert.equal(result.stopped, true);
});

test('a locked account stops polling at once', async t => {
  const result = await signIns(t, () => dexcomError(500, 'SSO_AuthenticateMaxAttemptsExceeded'), 24);
  assert.equal(result.calls, 1);
  assert.equal(result.stopped, true);
  assert.match(result.output, /locked the account \(SSO_AuthenticateMaxAttemptsExceeded\)/);
});

// The same status as a refused password, without the Code that says so.
for (const [name, failure] of [
  ['HTTP 500 without a credentials code', () => dexcomError(500, 'InternalError')],
  ['HTTP 500 with no body', () => dexcomError(500)],
  ['HTTP 503', () => dexcomError(503, 'ServiceUnavailable')],
  ['a refused connection', () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })]
]) {
  test(`an outage (${name}) keeps retrying`, async t => {
    const result = await signIns(t, failure, 3);
    assert.equal(result.stopped, false);
    assert.ok(result.calls > 3, `only ${result.calls} sign-ins in 3 hours`);
    assert.doesNotMatch(result.output, /polling stopped/);
  });
}

test('an accepted session clears the refusal count', async () => {
  let refuse = true;
  const source = dexcom(dexcom.validate(common).config, transport(async ({ path }) => {
    if (refuse) throw dexcomError(500, 'AccountPasswordInvalid');
    return { data: path.endsWith('LoginPublisherAccountById') ? 'synthetic-session' : 'synthetic-account-id' };
  }));
  for (let i = 0; i < 2; i++) {
    await assert.rejects(source.authFromCredentials(), error => !error.permanent);
  }
  refuse = false;
  await source.sessionFromAuth(await source.authFromCredentials());
  refuse = true;
  for (let i = 0; i < 2; i++) {
    await assert.rejects(source.authFromCredentials(), error => !error.permanent);
  }
  await assert.rejects(source.authFromCredentials(), error => error.permanent === true);
});

test('Dexcom requests carry a bounded timeout', async () => {
  const seen = [];
  const capture = transport(async ({ defaults }) => { seen.push(defaults.timeout); return { data: 'synthetic' }; });
  await dexcom(dexcom.validate(common).config, capture).authFromCredentials();
  await dexcom(dexcom.validate({ ...common, shareRequestTimeoutMs: '45000' }).config, capture).authFromCredentials();
  assert.deepEqual(seen, [30000, 45000]);

  for (const options of [
    { shareRequestTimeoutMs: 0 }, { shareRequestTimeoutMs: 999 }, { shareRequestTimeoutMs: 120001 },
    { shareRequestTimeoutMs: 'soon' }, { shareMaxRefusedLogins: 0 }, { shareMaxRefusedLogins: 11 }
  ]) assert.equal(dexcom.validate({ ...common, ...options }).ok, false, JSON.stringify(options));
});

test('a stalled Dexcom request times out instead of hanging', { timeout: 5000 }, async () => {
  // Accepts the connection and never answers, not even the TLS handshake.
  const sockets = [];
  const server = net.createServer(socket => sockets.push(socket));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const source = dexcom({ ...common, shareServer: `127.0.0.1:${server.address().port}`,
      shareRequestTimeoutMs: 50 }, axios, { error () {}, debug () {} });
    await assert.rejects(source.authFromCredentials(), error => {
      assert.equal(error.code, 'ECONNABORTED');
      assert.equal(error.permanent, undefined);
      return true;
    });
  } finally {
    sockets.forEach(socket => socket.destroy());
    await new Promise(resolve => server.close(resolve));
  }
});
