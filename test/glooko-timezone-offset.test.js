const assert = require('node:assert/strict');
const test = require('node:test');

const glookoSource = require('../lib/sources/glooko');

const common = { glookoEmail: 'user@example.com', glookoPassword: 'synthetic' };
const HOUR = 60 * 60 * 1000;

function offsetError (result) {
  return result.errors.some((e) => e.err.message === 'CONNECT_GLOOKO_TIMEZONE_OFFSET');
}

test('Glooko timezone offset: unset or empty is 0', () => {
  for (const value of [undefined, null, '', '  ']) {
    const result = glookoSource.validate({ ...common, glookoTimezoneOffset: value });
    assert.equal(result.ok, true, JSON.stringify(value));
    assert.equal(result.config.glookoTimezoneOffset, 0);
  }
});

test('Glooko timezone offset: numbers and numeric strings are hours from UTC', () => {
  assert.equal(glookoSource.validate({ ...common, glookoTimezoneOffset: 2 }).config.glookoTimezoneOffset, -2 * HOUR);
  assert.equal(glookoSource.validate({ ...common, glookoTimezoneOffset: '-8' }).config.glookoTimezoneOffset, 8 * HOUR);
  assert.equal(glookoSource.validate({ ...common, glookoTimezoneOffset: ' 5.5 ' }).config.glookoTimezoneOffset, -5.5 * HOUR);
  assert.equal(glookoSource.validate({ ...common, glookoTimezoneOffset: '0' }).ok, true);
});

test('Glooko timezone offset: a value that is not hours is refused, not read as 0', () => {
  for (const value of ['PST', 'UTC-8', '+02:00', 'NaN', 15, '-15']) {
    const result = glookoSource.validate({ ...common, glookoTimezoneOffset: value });
    assert.equal(result.ok, false, JSON.stringify(value));
    assert.equal(result.config.kind, 'disabled');
    assert.ok(offsetError(result), JSON.stringify(value));
  }
});

test('Glooko timezone offset: ignored, and not refused, when a valid timezone is set', () => {
  const result = glookoSource.validate({ ...common, glookoTimezoneOffset: 'PST', glookoTimezone: 'America/Los_Angeles' });
  assert.equal(result.ok, true);
  assert.equal(offsetError(result), false);
});
