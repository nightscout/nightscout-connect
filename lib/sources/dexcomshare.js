var createLogger = require('../logging');

var qs = require('qs');
var url = require('url');

var software = require('../../package.json');
var user_agent_string = [software.name, `${software.name}@${software.version}`, '"Dexcom Share"', software.homepage].join(', ');

var _known_servers = {
  ous: 'shareous1.dexcom.com',
  us: 'share2.dexcom.com'
}

var modDefaults = {
  "applicationId":"d89443d2-327c-4a6f-89e5-496bbb0317db"
// , "agent": [meta.name, meta.version].join('/')
, auth:  '/ShareWebServices/Services/General/AuthenticatePublisherAccount'
, login: '/ShareWebServices/Services/General/LoginPublisherAccountById'
, accept: 'application/json'
, mime: 'application/json'
, 'content-type': 'application/json'
, LatestGlucose: '/ShareWebServices/Services/Publisher/ReadPublisherLatestGlucoseValues'
// ?sessionID=e59c836f-5aeb-4b95-afa2-39cf2769fede&minutes=1440&maxCount=1"
};
// Dexcom answers a refused password with HTTP 500, the same status it uses
// when the service itself is failing, so the status code cannot tell "stop
// asking" from "try again later". The Code in the response body can.
var CREDENTIALS_REFUSED = [
  'AccountPasswordInvalid',
  'SSO_AuthenticatePasswordInvalid',
  'SSO_AuthenticateAccountNotFound',
  'AccountNotFound',
];
// Dexcom has locked the account after too many attempts: another attempt
// only extends the lockout, which also affects the person's own Dexcom app.
var ACCOUNT_LOCKED = [
  'SSO_AuthenticateMaxAttemptsExceeded',
];

// Dexcom no longer knows the session. This too comes with HTTP 500.
var SESSION_ENDED = [
  'SessionIdNotFound',
  'SessionNotValid',
];

function answerCode (err) {
  var data = err && err.response && err.response.data;
  return data && typeof data === 'object' ? data.Code : null;
}

function refusalCode (err) {
  var code = answerCode(err);
  if (CREDENTIALS_REFUSED.includes(code) || ACCOUNT_LOCKED.includes(code)) {
    return code;
  }
  return null;
}

function base_for (spec) {
  var server = spec.shareServer ? spec.shareServer : _known_servers[spec.shareRegion || 'us' ];
  var base = {
    protocol: 'https',
    host: server
  };
  return url.format(base);
}


// Map Dexcom's property values to Nightscout's.
function dex_to_entry (d) {
/*
[ { DT: '/Date(1426292016000-0700)/',
    ST: '/Date(1426295616000)/',
    Trend: 4,
    Value: 101,
    WT: '/Date(1426292039000)/' } ]
*/
  var regex = /\((.*)\)/;
  var wall = parseInt(d.WT.match(regex)[1]);
  var date = new Date(wall);
  var trend = matchTrend(d.Trend);
  
  var entry = {
    sgv: d.Value
  , date: wall
  , dateString: date.toISOString( )
  , trend: trend
  , direction: trendToDirection(trend)
  , device: 'nightscout-connect'
  , type: 'sgv'
  };
  return entry;
}

var DIRECTIONS = {
  NONE: 0
, DoubleUp: 1
, SingleUp: 2
, FortyFiveUp: 3
, Flat: 4
, FortyFiveDown: 5
, SingleDown: 6
, DoubleDown: 7
, 'NOT COMPUTABLE': 8
, 'RATE OUT OF RANGE': 9
};
function stringLowerCaseNoSpaces(str) {
  str = str.toLowerCase()
  while(str.indexOf(' ')>-1)
    str = str.replace(' ','');
  return str;
}


function copyObjectWithLowercaseKeys(obj) {
  // return a copy of obj but with each key transformed to lowercase
  // and spaces removed
  return Object.keys(obj).reduce(function (result, key)  {
    var newKey = stringLowerCaseNoSpaces(key);
    result[newKey] = obj[key];
    return result
  }, {});
}

var LCDIRECTIONS = copyObjectWithLowercaseKeys(DIRECTIONS);


function matchTrend(trend) {
  // attempt to match the trend based on
  // a) it is a number
  // b) it matches a key in DIRECTIONS
  // c) it matches a key in LCDIRECTIONS if converted to lowercase and all spaces removed

  if (typeof(trend) !== "string")
    return trend;

  if (trend in DIRECTIONS)
    return DIRECTIONS[trend];
    
  var lctrend = stringLowerCaseNoSpaces(trend);

  if (lctrend in LCDIRECTIONS) return LCDIRECTIONS[lctrend];
  return trend;
}

var Trends = (function ( ) {
  var keys = Object.keys(DIRECTIONS);
  var trends = keys.sort(function (a, b) {
    return DIRECTIONS[a] - DIRECTIONS[b];
  });
  return trends;
})( );
function directionToTrend (direction) {
  var trend = 8;
  if (direction in DIRECTIONS) {
    trend = DIRECTIONS[direction];
  }
  return trend;
}
function trendToDirection (trend) {
  return Trends[trend] || Trends[0];
}


function dexcomshareSource (opts, axios, log) {
  log = log || createLogger(opts.debug);

  var baseURL = base_for(opts);
  var default_headers = { 'Content-Type': modDefaults.mime,
                          'User-Agent': user_agent_string,
                          'Accept': modDefaults.mime };
  var http = axios.create({ baseURL, headers: default_headers,
    timeout: opts.shareRequestTimeoutMs || 30000 });
  var maxRefused = opts.shareMaxRefusedLogins || 3;
  // Consecutive sign-ins Dexcom refused; a session clears it. Once it
  // reaches maxRefused the error is marked permanent and polling stops. A
  // new password means a settings change and a restart, which starts over.
  var refused = 0;
  function checkRefused (err) {
    var code = refusalCode(err);
    if (!code) {
      return err;
    }
    refused++;
    if (ACCOUNT_LOCKED.includes(code)) {
      log.error(`Dexcom Share locked the account (${code}); polling stopped until restart. Check CONNECT_SHARE_ACCOUNT_NAME and CONNECT_SHARE_PASSWORD.`);
      err.permanent = true;
    } else if (refused >= maxRefused) {
      log.error(`Dexcom Share refused the sign-in ${refused} times in a row (${code}); polling stopped until restart. Check CONNECT_SHARE_ACCOUNT_NAME and CONNECT_SHARE_PASSWORD.`);
      err.permanent = true;
    }
    return err;
  }
  var impl = {
    authFromCredentials (creds, settings) {
      var headers = { };
      // var params = { };
      var params = { applicationId: modDefaults.applicationId };
      var body = {
        "password": opts.sharePassword
      , "applicationId" : modDefaults.applicationId
      , "accountName": opts.shareAccountName
      };
      return http.post(modDefaults.auth, body, { params, headers }).then((response) => {
        // Dexcom Share's Authenticate endpoint can return either a bare UUID string
        // (older accounts) or a JSON object that contains the accountId (newer/G7-era
        // accounts). Normalize to the bare UUID string so downstream sessionFromAuth
        // sends the correct shape.
        var data = response.data;
        if (data && typeof data === 'object' && data.accountId) {
          return data.accountId;
        }
        return data;
      })
      .catch((err) => {
        log.error("Dexcom authentication failed", err);
        // Propagate the failure as a rejection so the state machine treats it as a
        // real failure rather than silently passing an Error object downstream where
        // it gets serialized into the next request body.
        return Promise.reject(checkRefused(err));
      });
    },
    sessionFromAuth(account, settings) {
      // Defensive: accept either a bare UUID string or a wrapper object so we are
      // robust to both legacy and current Dexcom Authenticate response shapes.
      var accountId = (account && typeof account === 'object' && account.accountId)
        ? account.accountId
        : account;
      var body = {
        "password": opts.sharePassword
      , "applicationId" : modDefaults.applicationId
      , "accountId": accountId
      };
      var params = { applicationId: modDefaults.applicationId };
      var headers = { };
      return http.post(modDefaults.login, body, { params, headers }).then((response) => {
        refused = 0;
        return response.data;
      })
      .catch((err) => {
        log.error("Dexcom session request failed", err);
        // This request carries the password too.
        return Promise.reject(checkRefused(err));
      });
    },
    dataFromSesssion(session, last_known) {
      var two_days_ago = new Date( ).getTime( ) - (2 * 24 * 60 * 60 * 1000);
      // var last_mills = Math.max(two_days_ago, last_known.sgvs ? last_known.sgvs.mills : two_days_ago);
      var last_mills = Math.max(two_days_ago, (last_known && last_known.entries) ? last_known.entries.getTime( ) : two_days_ago);
      var last_glucose_at = new Date(last_mills);
      var maxCount = Math.ceil(((new Date( )).getTime( ) - last_mills) / (1000 * 60 * 5));
      var minutes = 5 * maxCount;
      var body = { };
      var params = {
        sessionID: session,
        minutes,
        maxCount,
      };
      return http.post(modDefaults.LatestGlucose, body, { params }).then((response) => {
        return response.data;
      })
      .catch((err) => {
        log.error("Dexcom glucose request failed", err);
        if (SESSION_ENDED.includes(answerCode(err))) err.sessionEnded = true;
        return Promise.reject(err);
      });
    },
    transformGlucose (data) {
      // Defensive: only map if we actually got an array back. Anything else (null,
      // an error object from a failed fetch, an unexpected response shape) becomes
      // an empty entries list rather than crashing the loop.
      if (!Array.isArray(data)) {
        return { entries: [ ] };
      }
      return { entries: data.map(dex_to_entry) };
    },
    align_to_glucose (last_known) {
      log.debug("Aligning Dexcom polling schedule");
      if (!last_known || !last_known.entries) {
        return;
      }
      // var last_glucose_at = new Date(last_known.sgvs.mills);
      var last_glucose_at = last_known.entries;
      var missing = ((new Date( )).getTime( ) - last_glucose_at.getTime( )) / (1000 * 60 * 5)
      if (missing > 1 && missing < 3) {
        log.debug("Dexcom polling schedule adjusted");

      }
      var next_due = last_glucose_at.getTime( ) + (Math.ceil(missing) * 1000 * 60 * 5);
      var buffer_lag = 18000; // 18 second buffer
      var jitter = Math.floor(Math.random( ) * 1000 * 18); // 18 second random
      var align_to = next_due + buffer_lag + jitter;
      return align_to;
    }

  };
  
  function tracker_for ( ) {
    // var { AxiosHarTracker } = require('axios-har-tracker');
    // var tracker = new AxiosHarTracker(http);
    var AxiosTracer = require('../trace-axios');
    var tracker = AxiosTracer(http);
    return tracker;
  }
  function generate_driver (builder) {
    builder.support_session({
      authenticate: impl.authFromCredentials,
      authorize: impl.sessionFromAuth,
      // refresh: impl.refreshSession,
      delays: {
        REFRESH_AFTER_SESSSION_DELAY: (1000 * 60 * 60 * 24 * 1) - 600000,
        EXPIRE_SESSION_DELAY: 1000 * 60 * 60 * 24 * 1,
      }
    });



    builder.register_loop('DexcomShare', {
      tracker: tracker_for,
      frame: {
        impl: impl.dataFromSesssion,
        align_schedule: impl.align_to_glucose,
        transform: impl.transformGlucose,
        backoff: {
        // wait 2.5 minutes * 2^attempt
          interval_ms: 2.5 * 60 * 1000

        },
        // only try 3 times to get data
        maxRetries: 2
      },
      // expect new data 5 minutes after last success
      expected_data_interval_ms: 5 * 60 * 1000,
      backoff: {
        // wait 2.5 minutes * 2^attempt
        interval_ms: 2.5 * 60 * 1000
      },
    });
    return builder;
  };
  impl.generate_driver = generate_driver;
  return impl;
}

dexcomshareSource.validate = function validate_inputs (input) {

  var baseURL = base_for(input);
  var config = { };
  var ok = false;
  var errors = [ ];
  /*
  input.shareRegion
  input.shareServer
  input.shareAccountName
  input.sharePassword
  */

  function boundedInteger(value, name, fallback, minimum, maximum) {
    if (value === undefined || value === null || value === '') return fallback;
    var number = Number(value);
    if (!Number.isInteger(number) || number < minimum || number > maximum) {
      errors.push({ desc: `${name} must be an integer from ${minimum} to ${maximum}`, err: new Error(name) });
      return fallback;
    }
    return number;
  }

  var config = {
    shareRegion: input.shareRegion,
    shareServer: input.shareServer,
    shareAccountName: input.shareAccountName,
    sharePassword: input.sharePassword,
    shareRequestTimeoutMs: boundedInteger(input.shareRequestTimeoutMs, 'CONNECT_SHARE_REQUEST_TIMEOUT_MS', 30000, 1000, 120000),
    shareMaxRefusedLogins: boundedInteger(input.shareMaxRefusedLogins, 'CONNECT_SHARE_MAX_REFUSED_LOGINS', 3, 1, 10),
    baseURL
  };
  if (!config.shareAccountName) {
    errors.push({desc: "Dexcom Share Account Name needed. CONNECT_SHARE_ACCOUNT_NAME must be a valid account name.", err: new Error('CONNECT_SHARE_ACCOUNT_NAME') } );
  }
  if (!config.sharePassword) {
    errors.push({desc: "Dexcom Share Password needed. CONNECT_SHARE_PASSWORD must be the password for the Dexcom Share account.", err: new Error('CONNECT_SHARE_PASSWORD') } );
  }
  ok = errors.length == 0;
  config.kind = ok ? 'dexcomshare' : 'disabled';
  return { ok, errors, config }
}

module.exports = dexcomshareSource;

