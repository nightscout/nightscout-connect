var createLogger = require('../../logging');
/*
*
* https://github.com/jonfawcett/glooko2nightscout-bridge/blob/master/index.js#L146
* Authors:
* Jeremy Pollock
* https://github.com/jpollock
* Jon Fawcett
* and others.
*/

var qs = require('qs');
var url = require('url');
var uid = require('uid');

var helper = require('./convert');
var timezone = require('./timezone');
var sync = require('./sync');
var mapper = require('./map');

function makeUid (length) {
  var generator = typeof uid === 'function' ? uid : uid.uid;
  return generator(length);
}

var _known_servers = {
  default: 'api.glooko.com'
, us: 'api.glooko.com'
, development: 'api.glooko.work'
, production: 'externalapi.glooko.com'
, eu: 'eu.api.glooko.com'
, 'de-fr': 'de-fr.api.glooko.com'
, ca: 'ca.api.glooko.com'
};
var _known_web_origins = {
  default: 'https://my.glooko.com',
  us: 'https://my.glooko.com',
  development: 'https://my.glooko.work',
  production: 'https://my.glooko.com',
  eu: 'https://eu.my.glooko.com',
  'de-fr': 'https://de-fr.my.glooko.com',
  ca: 'https://ca.my.glooko.com'
};

var Defaults = {
  "applicationId":"d89443d2-327c-4a6f-89e5-496bbb0317db"
, "lastGuid":"1e0c094e-1e54-4a4f-8e6a-f94484b53789" // hardcoded, random guid; no Glooko docs to explain need for param or why bad data works
, login: '/api/v2/users/sign_in'
, v3Login: '/api/v3/users/sign_in'
, WebSignIn: '/users/sign_in?locale=en-GB'
, mime: 'application/json'
, LatestFoods: '/api/v2/foods'
, LatestInsulins: '/api/v2/insulins'
, LatestPumpBasals: '/api/v2/pumps/scheduled_basals'
, LatestPumpBolus: '/api/v2/pumps/normal_boluses'
, LatestCGMReadings: '/api/v2/cgm/readings'
, PumpSettings: '/api/v2/external/pumps/settings'
, PumpEvents: '/api/v2/pumps/events'
, PumpAlarms: '/api/v2/pumps/alarms'
, V3GraphData: '/api/v3/graph/data'
, v3API: '/api/v3/graph/data?patient=_PATIENT_&startDate=_STARTDATE_&endDate=_ENDDATE_&series[]=automaticBolus&series[]=basalBarAutomated&series[]=basalBarAutomatedMax&series[]=basalBarAutomatedSuspend&series[]=basalLabels&series[]=basalModulation&series[]=bgAbove400&series[]=bgAbove400Manual&series[]=bgHigh&series[]=bgHighManual&series[]=bgLow&series[]=bgLowManual&series[]=bgNormal&series[]=bgNormalManual&series[]=bgTargets&series[]=carbNonManual&series[]=cgmCalibrationHigh&series[]=cgmCalibrationLow&series[]=cgmCalibrationNormal&series[]=cgmHigh&series[]=cgmLow&series[]=cgmNormal&series[]=deliveredBolus&series[]=deliveredBolus&series[]=extendedBolusStep&series[]=extendedBolusStep&series[]=gkCarb&series[]=gkInsulin&series[]=gkInsulin&series[]=gkInsulinBasal&series[]=gkInsulinBolus&series[]=gkInsulinOther&series[]=gkInsulinPremixed&series[]=injectionBolus&series[]=injectionBolus&series[]=interruptedBolus&series[]=interruptedBolus&series[]=lgsPlgs&series[]=overrideAboveBolus&series[]=overrideAboveBolus&series[]=overrideBelowBolus&series[]=overrideBelowBolus&series[]=pumpAdvisoryAlert&series[]=pumpAlarm&series[]=pumpBasaliqAutomaticMode&series[]=pumpBasaliqManualMode&series[]=pumpCamapsAutomaticMode&series[]=pumpCamapsBluetoothTurnedOffMode&series[]=pumpCamapsBoostMode&series[]=pumpCamapsDailyTotalInsulinExceededMode&series[]=pumpCamapsDepoweredMode&series[]=pumpCamapsEaseOffMode&series[]=pumpCamapsExtendedBolusNotAllowedMode&series[]=pumpCamapsManualMode&series[]=pumpCamapsNoCgmMode&series[]=pumpCamapsNoPumpConnectivityMode&series[]=pumpCamapsPumpDeliverySuspendedMode&series[]=pumpCamapsUnableToProceedMode&series[]=pumpControliqAutomaticMode&series[]=pumpControliqExerciseMode&series[]=pumpControliqManualMode&series[]=pumpControliqSleepMode&series[]=pumpGenericAutomaticMode&series[]=pumpGenericManualMode&series[]=pumpOp5AutomaticMode&series[]=pumpOp5HypoprotectMode&series[]=pumpOp5LimitedMode&series[]=pumpOp5ManualMode&series[]=reservoirChange&series[]=scheduledBasal&series[]=setSiteChange&series[]=suggestedBolus&series[]=suggestedBolus&series[]=suspendBasal&series[]=temporaryBasal&series[]=unusedScheduledBasal&locale=en-GB'
// ?sessionID=e59c836f-5aeb-4b95-afa2-39cf2769fede&minutes=1440&maxCount=1"
};
var V3_CGM_SERIES = [ 'cgmHigh', 'cgmNormal', 'cgmLow' ];

function base_for (spec) {
  var server = spec.glookoServer ? spec.glookoServer : _known_servers[spec.glookoEnv || 'default' ];
  var base = {
    protocol: 'https',
    host: server
  };
  return url.format(base);
}
function web_origin_for (spec) {
  if (spec.glookoWebOrigin) {
    return spec.glookoWebOrigin;
  }
  if (!spec.glookoServer && !spec.baseURL) {
    return _known_web_origins[spec.glookoEnv || 'default'];
  }
  var host = spec.glookoServer || url.parse(spec.baseURL).host;
  var derived = host.replace(/^api\./, 'my.').replace(/\.api\./, '.my.');
  return 'https://' + derived;
}
function boolish (value) {
  return value === true || value === 'true' || value === '1' || value === 1 || value === 'yes';
}
function authModeFor (value) {
  return [ 'api', 'v3', 'web', 'auto' ].includes(value) ? value : 'api';
}
function extractSetCookie (headers) {
  var cookies = headers && (headers['set-cookie'] || headers['Set-Cookie']);
  if (Array.isArray(cookies)) {
    return cookies[0];
  }
  return cookies;
}
function extractSessionCookie (headers) {
  var cookies = headers && (headers['set-cookie'] || headers['Set-Cookie']);
  var candidate = (Array.isArray(cookies) ? cookies : [cookies])
    .find((cookie) => typeof cookie === 'string' && cookie.startsWith('_logbook-web_session='));
  return candidate && candidate.split(';')[0];
}
function extractAuthenticityToken (html) {
  var match = html && html.match(/name=["']authenticity_token["'][^>]*value=["']([^"']+)["']/i);
  if (!match) {
    match = html && html.match(/value=["']([^"']+)["'][^>]*name=["']authenticity_token["']/i);
  }
  if (!match) {
    match = html && html.match(/name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i);
  }
  if (!match) {
    match = html && html.match(/content=["']([^"']+)["'][^>]*name=["']csrf-token["']/i);
  }
  return match && match[1];
}
function assertNoTwoFactorRequired (data) {
  var required = data && (data.twoFaRequired || data.two_fa_required || data.twoFactorRequired);
  if (required) {
    throw new Error('Glooko sign-in requires two-factor authentication, which nightscout-connect does not support yet.');
  }
}

function login_payload (opts) {
  var deviceId = opts.glookoDeviceId || makeUid(16);
  var serialNumber = opts.glookoSerialNumber || makeUid(24);
  var body = {
    "userLogin": {
      "email": opts.glookoEmail,
      "password": opts.glookoPassword
    },
    "deviceInformation": {
      "applicationType": "logbook",
      "os": "android",
      "osVersion": "33",
      "device": "Google Pixel 4a",
      "deviceManufacturer": "Google",
      "deviceModel": "Pixel 4a",
      "serialNumber": serialNumber,
      "clinicalResearch": false,
      "deviceId": deviceId,
      "applicationVersion": "6.1.3",
      "buildNumber": "0",
      "gitHash": "g4fbed2011b"
    }
  };
  return body;
}
function web_login_payload (opts, authenticityToken) {
  return qs.stringify({
    utf8: '✓',
    authenticity_token: authenticityToken,
    'user[email]': opts.glookoEmail,
    'user[password]': opts.glookoPassword,
    language: 'en',
    redirect_to: '/',
    commit: 'Log in'
  });
}
function readingValueInMgdl (reading) {
  var value = reading.value || reading.glucose || reading.sgv;
  if (!value || value <= 0) {
    return null;
  }
  // Glooko v2 CGM values are commonly encoded as mg/dL x 100.
  return value > 1000 ? Math.round(value / 100) : value;
}
function readingToEntry (timestampDelta, timeZone, reading) {
  if (!reading || reading.softDeleted) {
    return null;
  }
  var timestamp = reading.timestamp || reading.deviceTimestamp || reading.displayTime || reading.updatedAt;
  var sgv = readingValueInMgdl(reading);
  if (!timestamp || !sgv) {
    return null;
  }
  var date = timezone.timestampWithOffset(timestamp, timestampDelta, timeZone);
  return {
    type: 'sgv',
    device: 'nightscout-connect-glooko',
    date: date.getTime( ),
    dateString: date.toISOString( ),
    sgv,
    direction: 'Flat'
  };
}
function generate_nightscout_entries (readings, timestampDelta, timeZone) {
  if (!Array.isArray(readings)) {
    return [ ];
  }
  return readings.map(readingToEntry.bind(null, timestampDelta, timeZone)).filter(Boolean);
}
function meterUnitsFromProfile (profile) {
  var user = profile && (profile.currentUser || profile.currentPatient || profile.user || profile.patient);
  return user && (user.meterUnits || user.meter_units || user.units);
}
function convertDisplayGlucoseToMgdl (value, meterUnits) {
  if (!value || value <= 0) {
    return null;
  }
  if (meterUnits && /^mmol/i.test(meterUnits)) {
    return Math.round(value * 18.0143);
  }
  return Math.round(value);
}
function v3PointValueInMgdl (point, meterUnits) {
  if (point.value && point.value > 0) {
    return point.value > 1000 ? Math.round(point.value / 100) : Math.round(point.value);
  }
  return convertDisplayGlucoseToMgdl(point.y, meterUnits);
}
function v3PointToEntry (timestampDelta, timeZone, meterUnits, point) {
  if (!point || point.calculated) {
    return null;
  }
  var timestamp = point.timestamp || (point.x ? new Date(point.x * 1000).toISOString( ) : null);
  var sgv = v3PointValueInMgdl(point, meterUnits);
  if (!timestamp || !sgv) {
    return null;
  }
  // Live cross-checks against raw EGV displayTime show that graph x carries
  // the same fake-UTC local clock, not an absolute Unix clinical instant.
  var date = timezone.timestampWithOffset(timestamp, timestampDelta, timeZone);
  return {
    type: 'sgv',
    device: 'nightscout-connect-glooko-v3',
    date: date.getTime( ),
    dateString: date.toISOString( ),
    sgv,
    direction: 'Flat'
  };
}
function generate_v3_nightscout_entries (graph, timestampDelta, timeZone, userProfile) {
  if (!graph || !graph.series) {
    return [ ];
  }
  var meterUnits = meterUnitsFromProfile(userProfile);
  return V3_CGM_SERIES
    .reduce((all, name) => all.concat(Array.isArray(graph.series[name]) ? graph.series[name] : [ ]), [ ])
    .sort((a, b) => (a.x || 0) - (b.x || 0))
    .map(v3PointToEntry.bind(null, timestampDelta, timeZone, meterUnits))
    .filter(Boolean);
}
function getGlookoCode (session) {
  if (!session) return null;
  var user = session.user || {};
  var profile = session.userProfile || {};
  return user.userLogin && user.userLogin.glookoCode
    || user.user && user.user.glookoCode
    || profile.currentUser && profile.currentUser.glookoCode
    || profile.currentPatient && profile.currentPatient.glookoCode;
}
function constructV3GraphUrl (patientCode, startDate, endDate) {
  var seriesParams = V3_CGM_SERIES.map((series) => 'series[]=' + encodeURIComponent(series)).join('&');
  return Defaults.V3GraphData
    + '?patient=' + encodeURIComponent(patientCode)
    + '&startDate=' + encodeURIComponent(startDate.toISOString( ))
    + '&endDate=' + encodeURIComponent(endDate.toISOString( ))
    + '&' + seriesParams
    + '&locale=en&insulinTooltips=false&filterBgReadings=false&splitByDay=false';
}
function glookoSource (opts, axios, log) {
  log = log || createLogger(opts.debug);
  var webOrigin = opts.glookoWebOrigin || web_origin_for(opts);
  var default_headers = { 'Content-Type': Defaults.mime,
                          'Accept': 'application/json, text/plain, */*',
                          'Accept-Encoding': 'gzip, deflate, br',
                          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Safari/605.1.15',
                          'Referer': webOrigin + '/',
                          'Origin': webOrigin,
                          'Connection': 'keep-alive',
                          'Accept-Language': 'en-GB,en;q=0.9'
                          };
  var baseURL = opts.baseURL;
  var baseHost = url.parse(baseURL).host;
  //console.log('GLOOKO OPTS', opts);
  var http = axios.create({ baseURL, headers: default_headers, timeout: 30000 });
  // Rejected Axios requests carry credentials, cookies and medical payloads.
  // Keep only transport/status information before errors reach the state machine.
  for (const method of ['get', 'post']) {
    if (typeof http[method] !== 'function') continue;
    const request = http[method].bind(http);
    http[method] = (...args) => Promise.resolve().then(() => request(...args)).catch(error => {
      if (!error || (!error.isAxiosError && !error.config)) throw error;
      const safe = new Error('Glooko request failed');
      safe.code = error.code;
      if (error.response) safe.response = { status: error.response.status };
      throw safe;
    });
  }
  var impl = {
    authFromCredentials ( ) {
      function apiLogin ( ) {
      var payload = login_payload(opts);
      return http.post(Defaults.login, payload).then((response) => {
        log.debug("Glooko authentication completed");
          assertNoTwoFactorRequired(response.data);
          return { cookies: extractSetCookie(response.headers), user: response.data };
      });
      }
      // Nocturne's Glooko connector uses the JSON v3 sign-in for accounts
      // whose v2 API sign-in is rejected; the patient code is fetched below.
      function v3Login ( ) {
        return http.post(Defaults.v3Login, {
          user: { email: opts.glookoEmail, password: opts.glookoPassword }
        }).then((response) => {
          assertNoTwoFactorRequired(response.data);
          var cookie = extractSessionCookie(response.headers);
          if (!cookie) {
            throw new Error('Glooko v3 sign-in did not return a session cookie.');
          }
          return { cookies: cookie, user: response.data };
        });
      }
      function webLogin ( ) {
        return http.get(Defaults.WebSignIn).then((response) => {
          var authenticityToken = extractAuthenticityToken(response.data);
          var firstCookie = extractSetCookie(response.headers);
          if (!authenticityToken) {
            return Promise.reject(new Error('Glooko web login did not include authenticity_token.'));
          }
          var headers = {
            ...default_headers,
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': firstCookie
          };
          return http.post('/users/sign_in?id=login_form', web_login_payload(opts, authenticityToken), { headers });
        }).then((response) => {
          assertNoTwoFactorRequired(response.data);
          var cookie = extractSetCookie(response.headers);
          if (!cookie) {
            return Promise.reject(new Error('Glooko web login did not return a session cookie.'));
          }
          return { cookies: cookie, user: response.data || { } };
        });
      }
      if (opts.glookoAuthMode === 'web') {
        return webLogin( );
      }
      if (opts.glookoAuthMode === 'v3') {
        return v3Login( );
      }
      if (opts.glookoAuthMode === 'auto') {
        return apiLogin( ).catch((err) => {
          var status = err && err.response && err.response.status;
          if (status === 422) {
            return v3Login( ).catch((v3Error) => {
              if (v3Error && v3Error.response && v3Error.response.status === 422) return webLogin( );
              throw v3Error;
            });
          }
          return Promise.reject(err);
        });
      }
      return apiLogin( );
    },
    sessionFromAuth (auth) {
      if (getGlookoCode(auth)) return Promise.resolve(auth);
      var headers = { ...default_headers, Cookie: auth.cookies, Host: baseHost };
      return http.get('/api/v3/session/users', { headers, params: {} }).then((response) => {
        var session = { ...auth, userProfile: response.data };
        if (!getGlookoCode(session)) {
          throw new Error('Glooko session profile did not include a patient code.');
        }
        return session;
      });
    },
    dataFromSesssion (session, last_known) {
      if (!getGlookoCode(session)) {
        return Promise.reject(new Error('Glooko patient code is unavailable; cannot fetch data.'));
      }
      if (opts.glookoDataMode === 'sync') {
        return sync.collect((path, params) => http.get(path, {
          headers: { Cookie: session.cookies }, params, timeout: 30000
        }).then(response => response.data), session, opts, last_known);
      }
      var two_days_ago = new Date( ).getTime( ) - (2 * 24 * 60 * 60 * 1000);
      function paramsFor (collection) {
        var bookmark = last_known && last_known[collection];
        var last_mills = Math.max(two_days_ago, bookmark ? bookmark.getTime( ) : two_days_ago);
        return {
          lastGuid: Defaults.lastGuid,
          lastUpdatedAt: new Date(last_mills).toISOString( ),
          limit: Math.ceil(((new Date( )).getTime( ) - last_mills) / (1000 * 60 * 5))
        };
      }
      var treatmentParams = paramsFor('treatments');
      var entryParams = paramsFor('entries');
      var cgmV2Error = null;

      // Glooko's own guid, not a timestamp: sync lag means an event can arrive
      // after a bolus that happened later, and a time cursor would skip it.
      // Seeded from Nightscout at startup and topped up as we post, so a
      // restart does not re-import the whole window.
      var seen_guids = new Set((last_known && last_known.seenGuids) || [ ]);

      function fetcher (endpoint, params) {
        var headers = { ...default_headers };
        headers["Cookie"] = session.cookies;
        headers["Host"] = baseHost;
        headers["Sec-Fetch-Dest"] = "empty";
        headers["Sec-Fetch-Mode"] = "cors";
        headers["Sec-Fetch-Site"] = "same-site";
        log.debug("Glooko data requested");
        return http.get(endpoint, { headers, params })
          .then((resp) => resp.data);
      }

      function fetchV2 (endpoint, params, collection) {
        return fetcher(endpoint, params).catch((err) => {
          var status = err && err.response && err.response.status;
          if (collection !== 'readings' || status !== 422 || !opts.glookoUseV3Graph) {
            return Promise.reject(err);
          }
          cgmV2Error = err;
          log.warn('Glooko v2 ' + collection + ' request rejected' +
            (Number.isInteger(status) ? ' (HTTP ' + status + ')' : '') + '; using v3 graph');
          return { [collection]: [ ] };
        });
      }

      // 2023-06-11T00:00:00.000Z
      // 2023-06-11T23:59:59.999Z

      const myDate = new Date();
      const dateString = myDate.getFullYear() + '-'
         + ('0' + (myDate.getMonth()+1)).slice(-2) + '-'
        + ('0' + myDate.getDate()).slice(-2);

      /*
      console.log('SESSION USER', session.user);
      let v3APIURL = Defaults.v3API.replace('_PATIENT_',session.user.userLogin.glookoCode).replace('_STARTDATE_', dateString + "T00:00:00.000Z").replace('_ENDDATE_', dateString + 'T23:59:59.999Z');
      */      
      function constructUrl(endpoint) {
        //?patient=orange-waywood-8651&startDate=2020-01-08T06:07:00.000Z&endDate=2020-01-09T06:07:00.000Z
        const myDate = new Date();
        const startDate = new Date(two_days_ago); // myDate.getTime() - 6 * 60 * 60 * 1000);
        const patientCode = getGlookoCode(session);
        // Whether the code resolved is the diagnostic; the code itself is an
        // account identifier and does not belong in a log.
        log.debug('Glooko patient code ' + (patientCode ? 'resolved' : 'missing'));
        if (!patientCode) {
          return null;
        }

        const url = endpoint + "?patient=" + patientCode
         + "&startDate=" + startDate.toISOString()
         + "&endDate=" + myDate.toISOString();

        return url;
      }

      // Pod/site events are sparse - one burst every ~3 days - so they need a
      // wider window than the 5-minute CGM cursor gives. Shares nothing with
      // `params` on purpose.
      function eventsFetcher (endpoint, optional) {
        var pc = getGlookoCode(session);
        if (!pc) { return Promise.resolve({ events: [ ] }); }
        var wideStart = new Date(new Date( ).getTime( ) - 14 * 24 * 60 * 60 * 1000);
        // Every parameter goes through requestParams rather than into the URL:
        // these endpoints need all six or they answer 422, and keeping them out
        // of the path means the patient code stays out of the fetcher's log
        // line. The window is deliberately wider than the CGM cursor's - a pod
        // change is not worth missing because it synced late.
        return fetcher(endpoint, {
          patient: pc,
          startDate: wideStart.toISOString( ),
          endDate: new Date( ).toISOString( ),
          lastGuid: Defaults.lastGuid,
          lastUpdatedAt: wideStart.toISOString( ),
          limit: 1000
        }).catch(function (e) {
          if (!optional) return Promise.reject(e);
          log.debug('Glooko optional history request failed' +
            (e && e.response && Number.isInteger(e.response.status) ? ' (HTTP ' + e.response.status + ')' : ''));
          return { events: [ ], alarms: [ ] };
        });
      }

      const pumpBasalsUrl = constructUrl(Defaults.LatestPumpBasals);
      const pumpBolusUrl = constructUrl(Defaults.LatestPumpBolus);
      const cgmReadingsUrl = constructUrl(Defaults.LatestCGMReadings);
      const v2Fetches = pumpBasalsUrl && pumpBolusUrl && cgmReadingsUrl
        ? [
            //fetcher(v3APIURL)
            //fetcher(constructUrl(Defaults.LatestFoods)),
            //fetcher(constructUrl(Defaults.LatestInsulins)),
            fetchV2(pumpBasalsUrl, treatmentParams, 'scheduledBasals'),
            fetchV2(pumpBolusUrl, treatmentParams, 'normalBoluses'),
            fetchV2(cgmReadingsUrl, entryParams, 'readings'),
            eventsFetcher(Defaults.PumpEvents),
            eventsFetcher(Defaults.PumpAlarms),
            eventsFetcher(Defaults.LatestPumpBasals, true),
            //fetcher(constructUrl(Defaults.PumpSettings))
          ]
        : [
            Promise.resolve({ scheduledBasals: [] }),
            Promise.resolve({ normalBoluses: [] }),
            Promise.resolve({ readings: [] }),
            Promise.resolve({ events: [] }),
            Promise.resolve({ alarms: [] }),
            Promise.resolve({ scheduledBasals: [] })
          ];

      return Promise.all(v2Fetches).then(function (results) {
          //console.log(results);
         var some = {
            //food: results[0].foods,
            //insulins: results[1].insulins,
            scheduledBasals: results[0].scheduledBasals,
            normalBoluses: ((results[1] && results[1].normalBoluses) || [ ]).filter(function (b) {
              return b && !b.softDeleted && (!b.guid || !seen_guids.has(b.guid));
            }),
            readings: results[2].readings,
            userProfile: session.userProfile,
            pumpEvents: ((results[3] && results[3].events) || [ ]).filter(function (e) {
              if (!e || e.softDeleted || !e.pumpTimestamp || !e.guid) { return false; }
              return !seen_guids.has(e.guid);
            }),
            pumpAlarms: ((results[4] && results[4].alarms) || [ ]).filter(function (a) {
              if (!a || a.soft_deleted || a.duplicate || !a.pump_timestamp || !a.guid) { return false; }
              return !seen_guids.has(a.guid);
            }),
            wideBasals: ((results[5] && results[5].scheduledBasals && results[5].scheduledBasals.length
              ? results[5].scheduledBasals : results[0].scheduledBasals) || [ ]).filter(function (b) {
              if (!b || b.softDeleted || !b.pumpTimestamp || !b.guid) { return false; }
              return !seen_guids.has(b.guid);
            }),
         };
         // Counts only: alarm codes and pump events are the person's device history.
         if ((some.pumpAlarms && some.pumpAlarms.length) || (some.pumpEvents && some.pumpEvents.length)) {
           log.debug('Glooko new records: ' + (some.pumpAlarms || []).length + ' alarms, ' +
             (some.pumpEvents || []).length + ' pump events');
         }

         //console.log('food sample', JSON.stringify(some.food[0]));
         //console.log('insulins sample', JSON.stringify(some.insulins[0]));
         //console.log('scheduledBasals sample', JSON.stringify(some.scheduledBasals[0]));
         //console.log('normalBoluses sample', JSON.stringify(some.normalBoluses[0]));
         //console.log('readings sample', JSON.stringify(some.readings[0]));
         //console.log('settings sample', JSON.stringify(results[4]));

          //console.log('GLOOKO DATA FETCH', results, some);
          //console.log('GOT RESULTS FROM GLOOKO', results);
          // A non-empty v2 response may contain meter-style records (for
          // example bg_value/display_time) rather than convertible CGM data.
          // Fall back when none of its records can become Nightscout entries.
          if (!opts.glookoUseV3Graph || generate_nightscout_entries(
            some.readings, opts.glookoTimezoneOffset, opts.glookoTimezone
          ).length) {
            return some;
          }
          var patientCode = getGlookoCode(session);
          if (!patientCode) {
            return fetcher('/api/v3/session/users', {})
              .then((profile) => ({ ...some, userProfile: profile }))
              .then((withProfile) => {
                var profileCode = withProfile.userProfile && (withProfile.userProfile.currentUser && withProfile.userProfile.currentUser.glookoCode || withProfile.userProfile.currentPatient && withProfile.userProfile.currentPatient.glookoCode);
                if (!profileCode) {
                  return withProfile;
                }
                return fetcher(constructV3GraphUrl(profileCode, new Date(two_days_ago), new Date( )), {})
                  .then((v3Graph) => ({ ...withProfile, v3Graph }));
              })
              .catch((err) => {
                log.error("Glooko v3 profile or graph fetch failed", err);
                if (cgmV2Error) return Promise.reject(err);
                return some;
              });
          }
          return fetcher(constructV3GraphUrl(patientCode, new Date(two_days_ago), new Date( )), {})
            .then((v3Graph) => ({ ...some, v3Graph }))
            .catch((err) => {
              log.error("Glooko v3 graph fetch failed", err);
              if (cgmV2Error) return Promise.reject(err);
              return some;
            });
        });
    },
    align_to_glucose ( ) {
      // TODO
    },
    transformData (batch) {
      if (batch && batch.syncVersion === 1) {
        const mapped = mapper.transform(batch, opts);
        const unavailable = Object.entries(batch.diagnostics || {}).filter(([,value])=>value.unavailable).map(([key])=>key);
        if (Object.keys(mapped.glookoSync.warnings).length || unavailable.length) {
          const counts = Object.entries(mapped.glookoSync.warnings).map(([code, count]) => code + ' x' + count);
          log.warn('Glooko sync warnings: ' + (counts.join(', ') || 'none') +
            (unavailable.length ? '; unavailable: ' + unavailable.join(', ') : ''));
        }
        return mapped;
      }
      // TODO
      log.debug("Glooko data transformation started");
      //console.log("TODO TRANSFORM", batch);
      var treatments = helper.generate_nightscout_treatments(batch, opts.glookoTimezoneOffset, opts.glookoTimezone);
      // Running Glooko alongside a direct CGM source (dexcomshare, librelinkup)
      // means both write the same readings a second apart - same values, so
      // averages survive, but anything counting readings is inflated. Set
      // CONNECT_GLOOKO_SKIP_ENTRIES=true on the instance whose CGM comes from
      // elsewhere; Glooko still provides every treatment.
      if (opts.glookoSkipEntries) {
        var only = { entries: [ ], treatments };
        var ds = helper.generate_nightscout_devicestatus(batch, opts.glookoTimezoneOffset, opts.glookoTimezone);
        if (ds && ds.length) only.devicestatus = ds;
        return only;
      }
      var entries = generate_nightscout_entries(batch && batch.readings, opts.glookoTimezoneOffset, opts.glookoTimezone);
      if (!entries.length && opts.glookoUseV3Graph) {
        entries = generate_v3_nightscout_entries(batch && batch.v3Graph, opts.glookoTimezoneOffset, opts.glookoTimezone, batch && batch.userProfile);
      }
      var devicestatus = helper.generate_nightscout_devicestatus(batch, opts.glookoTimezoneOffset, opts.glookoTimezone);
      // Only add the key when there is something in it. Callers - and the
      // upstream tests - expect { entries, treatments } from a transform with
      // no device status to report.
      var out = { entries, treatments };
      if (devicestatus && devicestatus.length) out.devicestatus = devicestatus;
      return out;
    },
  };
  function tracker_for ( ) {
    // var { AxiosHarTracker } = require('axios-har-tracker');
    // var tracker = new AxiosHarTracker(http);
    var AxiosTracer = require('../../trace-axios');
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

    builder.register_loop('Glooko', {
      tracker: tracker_for,
      frame: {
        impl: impl.dataFromSesssion,
        align_schedule: impl.align_to_glucose,
        transform: impl.transformData,
        backoff: {
        // wait 2.5 minutes * 2^attempt
          interval_ms: 2.5 * 60 * 1000

        },
        // only try 3 times to get data
        maxRetries: 1
      },
      // expect new data 5 minutes after last success
      expected_data_interval_ms: 5 * 60 * 1000,
      backoff: {
        // wait 2.5 minutes * 2^attempt
        interval_ms: 2.5 * 60 * 1000
      },
    });
    return builder;
  }
  impl.generate_driver = generate_driver;
  return impl;
}

glookoSource.validate = function validate_inputs (input) {
  var ok = false;
  var baseURL = base_for(input);

  // CONNECT_GLOOKO_TIMEZONE_OFFSET is hours from UTC. Unset is 0. Anything that
  // is not a number of hours from -14 to 14 is refused below rather than read
  // as 0, which would shift every record by the site's real offset.
  const offsetGiven = input.glookoTimezoneOffset !== undefined && input.glookoTimezoneOffset !== null
    && String(input.glookoTimezoneOffset).trim() !== '';
  const offsetHours = offsetGiven ? Number(String(input.glookoTimezoneOffset).trim()) : 0;
  const offsetValid = Number.isFinite(offsetHours) && offsetHours >= -14 && offsetHours <= 14;
  const offset = offsetValid ? (offsetHours * -60 * 60 * 1000) || 0 : 0;

  var config = {
    glookoEnv: input.glookoEnv,
    glookoServer: input.glookoServer,
    glookoEmail: input.glookoEmail,
    glookoPassword: input.glookoPassword,
    glookoTimezone: input.glookoTimezone,
    glookoTimezoneOffset: offset,
    glookoSkipEntries: boolish(input.glookoSkipEntries),
    glookoDeviceId: input.glookoDeviceId || makeUid(16),
    glookoSerialNumber: input.glookoSerialNumber || makeUid(24),
    glookoWebOrigin: web_origin_for(input),
    glookoUseV3Graph: boolish(input.glookoUseV3Graph),
    glookoAuthMode: authModeFor(input.glookoAuthMode),
    glookoDataMode: input.glookoDataMode || 'sync',
    glookoLookbackDays: Number(input.glookoLookbackDays || 14),
    glookoImportProfile: boolish(input.glookoImportProfile),
    glookoExtendedBolusDurationUnit: input.glookoExtendedBolusDurationUnit,
    baseURL
  };
  var errors = [ ];
  if (!['sync', 'legacy'].includes(config.glookoDataMode)) {
    errors.push({ desc: 'CONNECT_GLOOKO_DATA_MODE must be sync or legacy.', err: new Error('CONNECT_GLOOKO_DATA_MODE') });
  }
  if (!Number.isInteger(config.glookoLookbackDays) || config.glookoLookbackDays < 1 || config.glookoLookbackDays > 90) {
    errors.push({ desc: 'CONNECT_GLOOKO_LOOKBACK_DAYS must be an integer from 1 to 90.', err: new Error('CONNECT_GLOOKO_LOOKBACK_DAYS') });
  }
  if (config.glookoExtendedBolusDurationUnit && !['seconds', 'minutes'].includes(config.glookoExtendedBolusDurationUnit)) {
    errors.push({ desc: 'CONNECT_GLOOKO_EXTENDED_BOLUS_DURATION_UNIT must be seconds or minutes.', err: new Error('CONNECT_GLOOKO_EXTENDED_BOLUS_DURATION_UNIT') });
  }
  if (!config.glookoEmail) {
    errors.push({desc: "The Glooko User Login Email is required.. CONNECT_GLOOKO_EMAIL must be an email belonging to an active Glooko User to log in.", err: new Error('CONNECT_GLOOKO_EMAIL') } );
  }
  if (!config.glookoPassword) {
    errors.push({desc: "Glooko User Login Password is required. CONNECT_GLOOKO_PASSWORD must be the password for the Glooko User Login.", err: new Error('CONNECT_GLOOKO_PASSWORD') } );
  }
  if (!timezone.isValidTimezone(config.glookoTimezone)) {
    errors.push({
      desc: "CONNECT_GLOOKO_TIMEZONE must be a valid IANA timezone, for example Europe/Prague.",
      err: new Error('CONNECT_GLOOKO_TIMEZONE')
    });
  }
  // CONNECT_GLOOKO_TIMEZONE takes precedence, so a bad offset beside a valid
  // timezone is never used and does not stop the source.
  if (!offsetValid && !config.glookoTimezone) {
    errors.push({
      desc: 'CONNECT_GLOOKO_TIMEZONE_OFFSET must be a number of hours from -14 to 14, for example -8 or 5.5. To follow daylight saving time, set CONNECT_GLOOKO_TIMEZONE instead, for example America/Los_Angeles.',
      err: new Error('CONNECT_GLOOKO_TIMEZONE_OFFSET')
    });
  }
  if (!input.glookoServer && !_known_servers[input.glookoEnv || 'default']) {
    errors.push({
      desc: 'CONNECT_GLOOKO_ENV must name a supported region or CONNECT_GLOOKO_SERVER must be set.',
      err: new Error('CONNECT_GLOOKO_ENV')
    });
  }
  ok = errors.length == 0;
  config.kind = ok ? 'glooko' : 'disabled';
  return { ok, errors, config };
}
module.exports = glookoSource;
