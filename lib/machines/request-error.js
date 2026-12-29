'use strict';

// Only pass these scalar values between actors; request errors can contain
// credentials and medical payloads.
function status(error) {
  const value = Number(error && (error.status || (error.response && error.response.status)));
  return Number.isInteger(value) && value > 0 ? value : null;
}

function retryAfterMs(error) {
  const headers = error && error.response && error.response.headers;
  const value = headers && (headers['retry-after'] || headers['Retry-After']);
  const seconds = Number(value);
  const headerDelay = value === undefined ? 0
    : Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  const explicitDelay = Number(error && error.retryAfterMs);
  const duration = Math.max(Number.isFinite(headerDelay) ? headerDelay : 0,
    Number.isFinite(explicitDelay) ? explicitDelay : 0);
  return Math.max(0, Math.min(duration, 15 * 60 * 1000));
}

// A source marks an error `permanent` when asking again cannot fix it, such
// as a password the vendor has refused: the frame does not retry it and the
// cycle stops polling until the connector is restarted.
function permanent(error) {
  return Boolean(error && error.permanent);
}

// The vendor says the session is no longer good. HTTP 401 says so for any
// source; one whose vendor says it another way marks the error `sessionEnded`.
function sessionEnded(error) {
  return Boolean(error && error.sessionEnded) || status(error) === 401;
}

module.exports = { status, retryAfterMs, permanent, sessionEnded };
