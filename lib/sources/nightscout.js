var createLogger = require('../logging');
var requestError = require('../machines/request-error');
var GLOOKO_PLACE = require('../outputs/glooko-checkpoint').DEVICE;

// var qs = require('querystring');
var qs = require('qs');
var url = require('url');
var crypto = require('crypto');

var software = require('../../package.json');
var user_agent_string = [software.name, `${software.name}@${software.version}`, 'Nightscout API', software.homepage].join(', ');

// A request may take this long in all: a slow first copy still finishes.
var REQUEST_LIMIT_MS = 5 * 60 * 1000;
// Readings wait this long for the other collections, which is longer than the
// silence that ends a request.
var READINGS_WAIT_MS = 45000;

function encode_api_secret(plain) {
  var shasum = crypto.createHash('sha1');
  shasum.update(plain);
  return shasum.digest('hex').toLowerCase( );
}


function nightscoutSource (opts, axios, log) {
  log = log || createLogger(opts.debug);

  var endpoint = url.parse(opts.url);
  var baseURL = url.format({
    protocol: endpoint.protocol || 'https'
  , host: endpoint.host
  , pathname: endpoint.pathname
  });
  var params = qs.parse(endpoint.query);
  var apiSecret = opts.apiSecret;
  var apiHash = encode_api_secret(apiSecret);
  // TODO: token based support
  // stick data member from output of /api/v2/authorization/request/<token>
  // into Authorization: Bearer <jwt>
  // if (params.token) { }

  log.debug("Nightscout source configured");
  var default_headers = {
    'User-Agent': user_agent_string
  };
  // API-SECRET carries the site's secret hash. Redirects drop Authorization
  // and cookies when the host changes, but not custom headers, so name it.
  // The timeout matches the other sources: a connection that is accepted but
  // never answered would otherwise hold the feed forever.
  var http = axios.create({
    baseURL,
    headers: default_headers,
    sensitiveHeaders: [ 'API-SECRET' ],
    timeout: 30000
  });
  // `timeout` only counts silence. This also ends an answer that trickles in.
  var httpGet = http.get;
  http.get = (path, options) => httpGet(path, { signal: AbortSignal.timeout(REQUEST_LIMIT_MS), ...options });
  var sourceCollections = opts.sourceCollections || [ 'entries', 'treatments', 'devicestatus', 'profiles' ];
  if (typeof sourceCollections === 'string') {
    sourceCollections = sourceCollections.split(',').map((item) => item.trim()).filter(Boolean);
  }
  var collectionSet = new Set(sourceCollections);
  var sourceMaxCount = opts.sourceMaxCount || 1000;
  var unfinished = { }; // reads a poll did not wait for, by collection
  var failing = new Set( );
  function authHeaders (session) {
    var headers = { };
    if (session.bearer) {
      headers['Authorization'] = ['Bearer', session.bearer].join(' ');
    }
    return headers;
  }
  function sinceFor (last_known, collection) {
    var two_days_ago = new Date( ).getTime( ) - (2 * 24 * 60 * 60 * 1000);
    return (last_known && last_known[collection]) ? last_known[collection] : new Date(two_days_ago);
  }
  function fetchCollection (session, last_known, collection, path, field) {
    var since = sinceFor(last_known, collection);
    var query = { find: { [field]: { $gt: since.toISOString( ) } }, count: sourceMaxCount };
    log.debug("Nightscout collection requested");
    return http.get(path, { params: query, headers: authHeaders(session) }).then((resp) => resp.data || [ ]);
  }
  // Profiles are read in bounded pieces, not all of them on every poll.
  //
  // /api/v1/profile.json ignores `find` and answers the newest `count`
  // profiles by startDate. /api/v1/profiles.json applies `find`, but when the
  // query does not constrain startDate Nightscout adds startDate >= now - 4
  // days, so every query below names startDate explicitly.
  //
  // With no profile bookmark (a sink that stores no profiles yet) the source
  // reads the profiles that apply to the window the other collections copy
  // (the same 2 days): every profile starting in it, and the one in effect when
  // it starts. After that each poll reads the profiles created or saved since
  // the bookmark, whatever their startDate (the profile editor sets created_at
  // when it saves), and the newest profile, so a change to the profile in use
  // that leaves created_at alone (an API PUT) is seen too.
  var EPOCH = new Date(0).toISOString( );
  var profilesQueryable = true;
  function getProfiles (session, path, params) {
    return http.get(path, { params, headers: authHeaders(session) }).then((resp) => Array.isArray(resp.data) ? resp.data : [ ]);
  }
  function fetchProfiles (session, last_known) {
    if (!collectionSet.has('profiles')) {
      return Promise.resolve([ ]);
    }
    if (!profilesQueryable) {
      return getProfiles(session, '/api/v1/profile.json', { count: sourceMaxCount });
    }
    var bookmark = last_known && last_known.profiles ? new Date(last_known.profiles) : null;
    var reads;
    if (bookmark && !isNaN(bookmark.getTime( ))) {
      reads = [
        getProfiles(session, '/api/v1/profiles.json', { find: { created_at: { $gt: bookmark.toISOString( ) }, startDate: { $gte: EPOCH } }, count: sourceMaxCount }),
        getProfiles(session, '/api/v1/profile.json', { count: 1 })
      ];
    } else {
      var windowStart = sinceFor(null, 'profiles').toISOString( );
      reads = [
        getProfiles(session, '/api/v1/profiles.json', { find: { startDate: { $gte: windowStart } }, count: sourceMaxCount }),
        getProfiles(session, '/api/v1/profiles.json', { find: { startDate: { $lt: windowStart } }, count: 1 })
      ];
    }
    return Promise.all(reads).then((lists) => {
      var seen = new Set( );
      return [ ].concat(...lists).filter((p) => {
        if (!p || p._id == null) return true;
        var key = String(p._id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }, (err) => {
      // Nightscout before 14 has no /api/v1/profiles; read the way earlier
      // connector versions did.
      if (requestError.status(err) !== 404) throw err;
      profilesQueryable = false;
      log.warn('The source Nightscout cannot filter profiles, so every profile is read on every poll. ' +
        'Updating the source Nightscout avoids this.');
      return getProfiles(session, '/api/v1/profile.json', { count: sourceMaxCount });
    });
  }
  // A reader subject created by an earlier nightscout-connect has `role`
  // instead of `roles`, so Nightscout gives it no roles and its reads are
  // refused. The connector reuses the subject by name and never changes the
  // source site, so it says once how to fix it. The message carries no
  // token, secret or URL.
  var READER_FIX = 'To fix this on the source Nightscout, open Admin Tools and either add the "readable" role ' +
    'to nightscout-connect-reader, or delete nightscout-connect-reader so nightscout-connect creates it again. ' +
    'nightscout-connect does not change the source site itself.';
  var READER_WARNINGS = {
    roleless: 'The source Nightscout already has a subject named nightscout-connect-reader, and it has no roles, ' +
      'so it cannot read any data. Earlier versions of nightscout-connect created it that way. ' + READER_FIX,
    unauthorized: 'The source Nightscout refused to let the subject named nightscout-connect-reader read data ' +
      '(HTTP 401). ' + READER_FIX
  };
  var readerWarned = { };
  var reusedReader = false;
  function warnReader (condition) {
    if (readerWarned[condition]) return;
    // A 401 from a role-less subject is the same problem, already reported.
    if (condition === 'unauthorized' && readerWarned.roleless) return;
    readerWarned[condition] = true;
    log.warn(READER_WARNINGS[condition]);
  }
  function getOrCreateReaderToken ( ) {
    if (!apiSecret) {
      return Promise.reject(new Error('Nightscout source token creation requires CONNECT_SOURCE_API_SECRET.'));
    }
    var authURL = '/api/v2/authorization/subjects';
    var headers = { 'API-SECRET': apiHash };
    return http.get(authURL, { headers }).then((resp) => {
      var body = resp.data;
      var match = body.filter((item) => item.name == 'nightscout-connect-reader').pop( );
      if (match) {
        reusedReader = true;
        if (!Array.isArray(match.roles) || !match.roles.length) warnReader('roleless');
        return match.accessToken;
      }
      reusedReader = false;
      var subject = {
        name: 'nightscout-connect-reader',
        roles: [ 'readable' ],
        notes: 'Used by nightscout-connect to read Nightscout as a source of data.'
      };
      return http.post(authURL, subject, { headers, signal: AbortSignal.timeout(REQUEST_LIMIT_MS) }).then((resp) => {
        return http.get(authURL, { headers }).then((resp) => {
          var body = resp.data;
          var match = body.filter((item) => item.name == 'nightscout-connect-reader').pop( );
          if (match) {
            params.token = match.accessToken;
            return params.token;
          }
          return Promise.reject(body);
        });

      });
    });
  }
  var impl = {
    authFromCredentials(creds, settings) {
      var checkURL = '/api/v1/verifyauth';
      // prefer using a token for traceability reasons
      if (params.token) return Promise.resolve(params.token);
      // check if it's already readable
      log.debug("Checking Nightscout read permission");
      return http.get(checkURL).then((resp) => {
        log.debug("Nightscout read permission checked");
        var checked = resp.data;
        if (checked.status == 200 && checked.message.canRead) {
          return Promise.resolve({ readable: checked });
        }

        // otherwise, it's not readable, exchange API Secret for
        // a token for traceability reasons.
        // create and record a preferred subject
        return getOrCreateReaderToken( );

      }).catch((err) => {
        log.error("Nightscout read permission check failed", err);
        if (apiSecret) {
          return getOrCreateReaderToken( );
        }
        return Promise.reject(err);
      });

    },
    sessionFromAuth(accessToken, settings) {
      var tokenUrl = '/api/v2/authorization/request/' + accessToken; 
      if (accessToken && accessToken.readable) {
        return Promise.resolve({ readable: accessToken.readable });
      }
      if (!accessToken) {
        return Promise.reject(new Error('Nightscout source authentication did not return an access token.'));
      }
      var headers = { };
      return http.get(tokenUrl, { headers }).then((resp) => {
        var body = resp.data;
        var session = {
          bearer: body.token
        , ttl: (body.exp - body.iat) * 1000
        , info: body
        }
        return session;
      });
    },
    align_to_glucose (last_known) {
      log.debug("Aligning Nightscout polling schedule");
      if (!last_known || !last_known.entries) {
        return;
      }
      // var last_glucose_at = new Date(last_known.sgvs.mills);
      var last_glucose_at = last_known.entries;
      var missing = ((new Date( )).getTime( ) - last_glucose_at.getTime( )) / (1000 * 60 * 5)
      if (missing > 1 && missing < 3) {
        log.debug("Nightscout polling schedule adjusted");

      }
      var next_due = last_glucose_at.getTime( ) + (Math.ceil(missing) * 1000 * 60 * 5);
      var buffer_lag = 18000; // 18 second buffer
      var jitter = Math.floor(Math.random( ) * 1000 * 18); // 18 second random
      var align_to = next_due + buffer_lag + jitter;
      return align_to;
      return next_due;
    },
    dataFromSesssion(session, last_known) {
      function checkReader (err) {
        if (reusedReader && requestError.status(err) === 401) warnReader('unauthorized');
      }
      // Readings do not depend on another collection. One that fails gives no
      // rows and is read again at the next poll. One that is slow goes on, and
      // the first poll after it is done stores its rows.
      async function optional (kind, read) {
        var timer;
        var late = new Promise((resolve) => { timer = setTimeout(resolve, READINGS_WAIT_MS); });
        var job = unfinished[kind] = unfinished[kind] || read( );
        job.catch(( ) => { }); // it may fail between two polls
        try {
          var rows = await Promise.race([ job, late ]);
          if (!rows) return [ ];
          delete unfinished[kind];
          if (failing.delete(kind)) log.warn(`Nightscout ${kind} can be read again`);
          return rows;
        } catch (err) {
          delete unfinished[kind];
          checkReader(err);
          // Without readings this failure is the poll's.
          if (!collectionSet.has('entries')) throw err;
          if (!failing.has(kind)) log.error(`Nightscout ${kind} could not be read; the other collections are still copied`, err);
          failing.add(kind);
          return [ ];
        } finally {
          clearTimeout(timer);
        }
      }
      return Promise.all([
        collectionSet.has('entries') ? fetchCollection(session, last_known, 'entries', '/api/v1/entries.json', 'dateString')
          .catch((err) => { checkReader(err); throw err; }) : [ ],
        collectionSet.has('treatments') ? optional('treatments', ( ) => fetchCollection(session, last_known, 'treatments', '/api/v1/treatments.json', 'created_at')) : [ ],
        collectionSet.has('devicestatus') ? optional('devicestatus', ( ) => fetchCollection(session, last_known, 'devicestatus', '/api/v1/devicestatus.json', 'created_at')) : [ ],
        optional('profiles', ( ) => fetchProfiles(session, last_known))
      ]).then(([ entries, treatments, devicestatus, profiles ]) => ({ entries, treatments, devicestatus, profiles }));
    },
    transformGlucose (data) {
      if (Array.isArray(data)) {
        return { entries: data, treatments: [ ], devicestatus: [ ], profiles: [ ] };
      }
      data = data || { };
      return {
        entries: Array.isArray(data.entries) ? data.entries : [ ],
        treatments: Array.isArray(data.treatments) ? data.treatments : [ ],
        // How far the source site has read Glooko is its own bookkeeping.
        devicestatus: (Array.isArray(data.devicestatus) ? data.devicestatus : [ ]).filter((d) => !d || d.device !== GLOOKO_PLACE),
        profiles: Array.isArray(data.profiles) ? data.profiles : [ ],
      };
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
        REFRESH_AFTER_SESSSION_DELAY: 28800000,
        EXPIRE_SESSION_DELAY: 28800000,
      }
    });



    builder.register_loop('NightscoutEntries', {
      tracker: tracker_for,
      frame: {
        impl: impl.dataFromSesssion,
        align_schedule: impl.align_to_glucose,
        transform: impl.transformGlucose,
        backoff: {
          // wait ten seconds before retrying to get data
          interval_ms: 10000

        },
        // only try 3 times to get data
        maxRetries: 3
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

nightscoutSource.validate = function validate_inputs (input) {
  var ok = false;
  var errors = [ ];
  var config = {
    url: input.sourceEndpoint,
    apiSecret: input.sourceApiSecret || '',
    sourceCollections: input.sourceCollections,
    sourceMaxCount: input.sourceMaxCount,
  };
  if (!config.url) {
    errors.push({desc: "Nightscout Connect source needed. CONNECT_SOURCE_ENDPOINT must be a url.", err: new Error(input.sourceEndpoint) } );
  }
  ok = errors.length == 0;
  config.kind = ok ? 'nightscout' : 'disabled';
  return { ok, errors, config }

}

module.exports = nightscoutSource;
