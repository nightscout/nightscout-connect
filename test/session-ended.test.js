const assert = require('node:assert/strict');
const test = require('node:test');
const { interpret } = require('xstate');
const { SimulatedClock } = require('xstate/lib/SimulatedClock');
const builder = require('../lib/builder');
const sources = require('../lib/sources');

// A session that the vendor ends before its own limit: the real poller and
// each real driver against a small fake vendor, in simulated time.
const HOUR = 60;
const quiet = { debug () {}, error () {}, info () {}, warn () {} };

function refusal (status, Code, headers = {}) {
  return Object.assign(new Error('synthetic refusal'), {
    isAxiosError: true, response: { status, headers, data: Code ? { Code } : {} }
  });
}

// signIn: the request that carries the credentials. reply(session): what the
// other requests of a sign-in, and a read, answer. used(options): the session
// a read carries.
const VENDORS = {
  dexcomshare: {
    env: { shareAccountName: 'synthetic', sharePassword: 'synthetic' },
    signIn: /AuthenticatePublisherAccount/,
    read: /ReadPublisher/,
    used: options => options.params.sessionID,
    reply: (path, session) => /LoginPublisher/.test(path) ? session : [],
    ended: () => refusal(500, 'SessionIdNotFound')
  },
  linkup: {
    env: { linkUpUsername: 'synthetic', linkUpPassword: 'synthetic' },
    signIn: /\/login$/,
    read: /\/graph$/,
    used: options => options.headers.Authorization.replace('Bearer ', ''),
    reply: (path, session) => /login/.test(path)
      ? { status: 0, data: { user: { id: 'synthetic' }, authTicket: { token: session } } }
      : /graph/.test(path) ? { status: 0, data: { graphData: [] } } : { status: 0, data: [{ patientId: 'synthetic' }] },
    ended: () => refusal(401)
  },
  glooko: {
    env: { glookoEmail: 'synthetic@example.invalid', glookoPassword: 'synthetic' },
    signIn: /\/sign_in/,
    read: /^(?!.*(sign_in|session\/users))/,
    used: options => /session-\d+/.exec(options.headers.Cookie)[0],
    // Glooko answers 404 for a feed the account does not have; the poll goes on.
    reply: path => {
      if (/sign_in/.test(path)) return { userLogin: { glookoCode: 'synthetic' } };
      if (/session\/users/.test(path)) return { currentPatient: { glookoCode: 'synthetic' } };
      if (/graph/.test(path)) return { series: { cgmHigh: [], cgmNormal: [], cgmLow: [] } };
      throw refusal(404);
    },
    ended: () => refusal(401)
  },
  nightscout: {
    env: { sourceEndpoint: 'https://source.example/?token=synthetic' },
    signIn: /authorization\/request/,
    read: /\/api\/v1\//,
    used: options => options.headers.Authorization.replace('Bearer ', ''),
    reply: (path, session) => /request/.test(path) ? { token: session, iat: 1, exp: 2 } : [],
    ended: () => refusal(401)
  }
};

// `refuse({ minute, session, reads })` returns the error for a read, or
// nothing. `signIn({ count })` may throw.
async function run (kind, hours, refuse, signIn = () => {}, env = {}) {
  const vendor = VENDORS[kind];
  const seen = { signIns: 0, stored: [], reads: 0 };
  let minute = 0;
  async function answer (path, options) {
    if (vendor.signIn.test(path)) {
      seen.signIns++;
      signIn({ count: seen.signIns });
    } else if (vendor.read.test(path)) {
      seen.reads++;
      const error = refuse({ minute, session: vendor.used(options), polls: seen.stored.length });
      if (error) throw error;
    }
    const session = 'session-' + seen.signIns;
    return { status: 200, headers: { 'set-cookie': [`_logbook-web_session=${session}; path=/`] }, data: vendor.reply(path, session) };
  }
  const axios = { create: () => ({
    get: (path, options) => answer(path, options),
    post: (path, body, options) => answer(path, options)
  }) };
  const driver = sources({ kind });
  const checked = driver.validate({ ...vendor.env, ...env });
  assert.equal(checked.ok, true, kind);
  const make = builder({ logger: quiet, output: async () => { seen.stored.push(minute); return {}; } });
  driver(checked.config, axios, quiet).generate_driver(make);
  const clock = new SimulatedClock();
  const actor = interpret(make(), { clock, logger: () => {} }).start();
  try {
    actor.send('START');
    for (; minute <= hours * HOUR; minute++) {
      for (let i = 0; i < 12; i++) {
        clock.increment(i ? 0 : 60000);
        await new Promise(setImmediate);
      }
    }
  } finally { actor.stop(); }
  const times = [ ...seen.stored, minute ];
  seen.longestGap = Math.max(...times.map((at, i) => at - (i ? times[i - 1] : 0)));
  return seen;
}

for (const [kind, vendor] of Object.entries(VENDORS)) {
  // LibreLinkUp's own limit is an hour, so three hours sign in three times
  // without any refusal; the others sign in once.
  const planned = kind === 'linkup' ? 3 : 1;

  test(`${kind}: a session that ended early is replaced at the next try`, async () => {
    const result = await run(kind, 3, ({ minute, session }) =>
      minute >= 20 && session === 'session-1' ? vendor.ended() : null);
    assert.ok(result.longestGap <= 12, `${result.longestGap} minutes without data`);
    assert.ok(result.signIns <= planned + 1, `${result.signIns} sign-ins`);
  });

  test(`${kind}: a vendor that refuses every session is asked for a new one once an hour at most`, async () => {
    const result = await run(kind, 24, ({ minute }) => minute >= 20 ? vendor.ended() : null);
    assert.ok(result.reads > 24, 'it keeps trying to read');
    assert.ok(result.signIns <= 25, `${result.signIns} sign-ins in 24 hours`);
  });
}

test('nightscout: the session is replaced too when readings are not copied', async () => {
  const result = await run('nightscout', 3, ({ minute, session }) =>
    minute >= 20 && session === 'session-1' ? refusal(401) : null, undefined, { sourceCollections: 'treatments' });
  assert.equal(result.signIns, 2);
});

test('dexcomshare: SessionNotValid ends the session too', async () => {
  const result = await run('dexcomshare', 1, ({ minute, session }) =>
    minute >= 20 && session === 'session-1' ? refusal(500, 'SessionNotValid') : null);
  assert.equal(result.signIns, 2);
  assert.ok(result.longestGap <= 12, `${result.longestGap} minutes without data`);
});

for (const [name, error] of [
  ['HTTP 500 without a code', () => refusal(500)],
  ['HTTP 500 with another code', () => refusal(500, 'InternalError')],
  ['HTTP 503', () => refusal(503)],
  ['HTTP 429', () => refusal(429)],
  ['a timeout', () => Object.assign(new Error('timeout'), { code: 'ECONNABORTED' })]
]) {
  test(`dexcomshare: reads that fail with ${name} keep the session`, async () => {
    const result = await run('dexcomshare', 12, ({ minute }) => minute >= 20 ? error() : null);
    assert.ok(result.reads > 12, 'it keeps trying to read');
    assert.equal(result.signIns, 1);
  });
}

test('dexcomshare: a password refused after the session ended still stops after three sign-ins', async () => {
  const result = await run('dexcomshare', 24,
    ({ minute }) => minute >= 20 ? refusal(500, 'SessionIdNotFound') : null,
    ({ count }) => { if (count > 1) throw refusal(500, 'AccountPasswordInvalid'); });
  assert.equal(result.signIns, 4);
});
