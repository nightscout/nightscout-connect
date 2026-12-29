# nightscout-connect

Nightscout's methods for synchronizing with common diabetes cloud providers.
This module provides a single entry point to Nightscout for similar modules
and allows managing http library and injecting dependencies from a single
point.


## Roadmap

* Nightscout
  * [x] hello world
  * [x] better gap finding
  * [x] glucose
  * [ ] treatments, profiles, devicestatus
* [x] Dexcom
* [x] Glooko
  * [x] fetch data
  * [x] translate treatments and v2 CGM readings (experimental)
* [x] LibreLinkUp
* [x] ~~Medtronic~~
  * [x] hello world
  * [x] glucose, stub devicestatus
  * [ ] treatments, profiles, devicestatus
* [ ] Tidepool
* [ ] Tandem
* [ ] ~~Diasend - obsolete~~

## Lower priority
* Better UI integration, diagnostics, test connection, fix errors, manage plugin...
* Generate predictable pattern eg sine for test.
* run in capture mode to generate up to date test fixtures
* better sidecar support
* better cli support (pipe to/from anywhere: `* | nightscout-connect | * `,
  file, fixtures, csv, json, web services...

## Help wanted
* more vendors
* better design suggestions
* testing, especially with real-world international accounts and version changes


## Brief Doc
* `ENABLE=connect` include the keyword `connect` in the `ENABLE` list.
* Environment variable prefix `CONNECT_`:
  * `CONNECT_SOURCE` - The name for the source of one of the supported inputs.  one of `nightscout`, `dexcomshare`, etc...
  * `CONNECT_DEBUG` - Opt in to routine connector diagnostics with `true` or
    `on`. By default, the Nightscout plugin inherits `env.debug.logging`
    (`DEBUG_LOGGING` in supporting Nightscout versions), or stays quiet when
    that setting is absent. An explicit `false` or `off` overrides server
    debugging. Restart Nightscout after changing the environment setting.
  * `CONNECT_START_JITTER_MS` - Spread the first upstream request over this
    many milliseconds after start. **Defaults to `0`**, which is the right
    answer for a self-hosted site: one connector is not a herd, and waiting
    would only delay your own first reading. Set it when many accounts share
    one process or one egress address - without it they all reach the vendor
    in the same instant, on every restart and every deploy, which is the
    pattern a per-IP rate limiter penalises.
  * `CONNECT_INTERVAL_JITTER_MS` - Spread the wait between polls over this
    many milliseconds. Also defaults to `0`. This applies only where the
    source has declined to align to the data's own schedule, which is the
    case when the vendor has produced nothing new - so it spreads a pool that
    would otherwise be retrying in step. When the source does align, its own
    driver decides the spread and this is not added.

    Both are capped at five minutes (`300000`). LibreLinkUp also has its own
    `CONNECT_LINK_UP_STARTUP_JITTER_MS` and `CONNECT_LINK_UP_INTERVAL_JITTER_MS`;
    where both are set, the wider window is used.

The embedded plugin logs warnings and failures regardless of debugging. Debug
output contains operation summaries; authentication/session objects, patient
records, HTTP response bodies and XState context are not dumped. HTTP failures
retain numeric status codes. Each connector has its own logger; the global
console is unchanged. CLI output targets and explicit HAR capture are separate
from this embedded-plugin logging setting.

## Testing

For LibreLinkUp regression coverage and a private local Nightscout installation
with multiple regional accounts, see the
[LibreLinkUp test lab guide](docs/librelinkup-live-test-plan.md).

The package has a Node test suite covering connector contracts and fake-server
Nightscout connectivity paths:

```
npm install
npm test
```

Current coverage includes Dexcom Share auth/session shapes, Nightscout
source/output token flows, LibreLinkUp regional and timestamp behavior, and
Glooko regional/device identity plus v2 CGM reading transforms.

Dexcom logging regressions cover valid/invalid startup, authentication, session
creation and glucose-fetch errors, plus two complete actor lifecycles per case.
The shared state machines emit fixed event labels instead of context/event dumps.
Dexcom failures retain their rejected error and log only the operation and numeric
HTTP status; credentials, account/session identifiers and remote error bodies or
messages are omitted. The startup tick-payload debug listener is removed.
MiniMed CareLink logging emits fixed operation labels instead of credentials,
SSO forms, cookies, bearer tokens, profile/patient records, glucose/pump payloads
or raw errors. Regression fixtures exercise authentication and consent, patient
and carepartner sessions, Guardian and pump fetches, refresh, transformation and
request failures using the real Axios client with an owned adapter. Returned
authentication/data values and propagated errors remain available to callers.
The internal Nightscout output also emits fixed labels instead of stored batches
or glucose/profile bookmarks. An output regression verifies records and
bookmarks remain available without logging those payloads.
These tests use owned fixtures, not live vendor accounts. They do not establish
that other source drivers or CLI capture output are free of sensitive data.



## How to use

For now there are two "output" devices available, internal Nightscout as a
plugin, or external Nightscout as a sidecar from the commnandline.
We will consider additional output targets.

### From Nightscout

This is a Nightscout plugin.  Enable the plugin by including the word `connect`
in the `ENABLE` list.  Select a data source by providing `CONNECT_SOURCE`.
Make sure to provide the credentials needed by your data source.  If they are
missing, the plugin will produce a helpful error through Nightscout indicating
which variables to set.

### From command line

Running from the commandline for development purposes, as a sidecar, for
example, use `npm install` and consider `npm ln` to place the
`nightscout-connect` shell script in your path. Once in your path, it will offer `--help` for all subcommands.

When using the external Nightscout output, provide:

* `CONNECT_NIGHTSCOUT_ENDPOINT=<destination Nightscout URL>`
* `CONNECT_API_SECRET=<destination Nightscout API secret>`


```
$ nightscout-connect --help
```
```
nightscout-connect <cmd> [args]

Commands:
  nightscout-connect capture <dir> [hint]  Runs as a background server forever.
  nightscout-connect forever [hint]        Runs as a background server forever.
  nightscout-connect demo                  a quick demo using timers instead of
                                           I/O
  nightscout-connect completion            generate completion script

Options:
  --version  Show version number                                       [boolean]
  --help     Show help                                                 [boolean]
```

`nightscout-connect` will read the environment variables the same way as Nightscout
extended variables using the prefix `CONNECT_`.
Development use typically consists of commands like this:

```
../cgm-remote-monitor/node_modules/.bin/env-cmd -f ../minimed-envs/subject.env nightscout-connect capture logs

```
Where `subject.env` typically consists of something like this:


```
CONNECT_API_SECRET=626753d7f62f000078e8f6e2
CONNECT_NIGHTSCOUT_ENDPOINT=http://localhost:3030
CONNECT_SOURCE=minimedcarelink
CONNECT_CARELINK_USERNAME=your username
CONNECT_CARELINK_PASSWORD=your password
CONNECT_CARELINK_REGION=your region
CONNECT_COUNTRY_CODE=your country code
```


## Input Data Sources

### Nightscout

> Work in progress

To sync from another Nightscout site, include `CONNECT_SOURCE_ENDPOINT` and
`CONNECT_SOURCE_API_SECRET`. 
* `CONNECT_SOURCE=nightscout`
* `CONNECT_SOURCE_ENDPOINT=<URL>`
* `CONNECT_SOURCE_API_SECRET=<OPTIONAL_API_SECRET>`
* `CONNECT_SOURCE_COLLECTIONS=entries,treatments,devicestatus,profiles`
* `CONNECT_SOURCE_MAX_COUNT=1000`

The `CONNECT_SOURCE_ENDPOINT` must be a fully qualified URL and may contain a
`?token=<subject>` query string to specify an accessToken.
The `CONNECT_SOURCE_API_SECRET`, if provided, will be used to create a token
called `nightscout-connect-reader`.  This information or the token provided in
the query will be used to read information from Nightscout and is optional if
the site is readable by default.

Select this driver by setting `CONNECT_SOURCE` equal to `nightscout`.

The Nightscout source copies entries, treatments, devicestatus, and profiles by
default. Set `CONNECT_SOURCE_COLLECTIONS` to a comma-separated subset if you
only want specific collections. Each collection uses its own cursor from the
destination output's gap analysis.

If treatments, device status or profiles cannot be read, the readings and the
other collections are still copied, and the failed one is read again at the next
poll. The log names it when it starts failing and when it works again. Readings
wait at most 45 seconds for a slow collection; it goes on and is stored by a
later poll. Each request to the source ends after five minutes.



### Dexcom Share
To synchronize from Dexcom Share use the following variables.
* `CONNECT_SOURCE=dexcomshare`
* `CONNECT_SHARE_ACCOUNT_NAME=`
* `CONNECT_SHARE_PASSWORD=`

Optional, `CONNECT_SHARE_REGION` and `CONNECT_SHARE_SERVER` do the same thing, only specify one.
* `CONNECT_SHARE_REGION=`  `ous` or `us`. `us` is the default if nothing is
  provided.  Selecting `us` sets `CONNECT_SHARE_SERVER` to `share2.dexcom.com`.
  Selecting `ous` here sets `CONNECT_SHARE_SERVER` to `shareous1.dexcom.com`.
* `CONNECT_SHARE_SERVER=` set the server domain to use.

Dexcom Share supports both older authentication responses that return a bare
account ID and newer G7-era responses that return `{ accountId: "..." }`.
Authentication and non-HTTP failures are surfaced to the state machine rather
than treated as empty data.

When Dexcom refuses the account name or password, polling stops after
`CONNECT_SHARE_MAX_REFUSED_LOGINS` sign-ins refused in a row (1–10, default 3),
with one log line naming Dexcom's reason. If Dexcom reports the account locked
for too many attempts, polling stops at once. Retrying a refused password does
not help and can lock the account, which also affects the Dexcom app. After
correcting the settings, restart to resume. Dexcom outages, including HTTP 500
answers without a credentials reason, keep retrying with backoff.
`CONNECT_SHARE_REQUEST_TIMEOUT_MS` bounds each Dexcom request (1000–120000,
default 30000), so polling recovers from a request that is never answered.

### When a vendor ends a session early
A source normally signs in once and keeps the session until its planned end. If
the vendor stops accepting the session before that, the next try signs in again.
This holds for every source that answers HTTP 401, and for Dexcom Share, which
answers HTTP 500 with a code that names the session. A new session that never
gave data is replaced at most once an hour. Outages do not cause sign-ins.
Only Dexcom Share stops after refused passwords; the other sources keep trying.


### Glooko

> Note: Experimental.

To synchronize from Glooko use the following variables.
* `CONNECT_SOURCE=glooko`
* `CONNECT_GLOOKO_EMAIL=`
* `CONNECT_GLOOKO_PASSWORD=`
* `CONNECT_GLOOKO_TIMEZONE=` optional IANA timezone, for example `Europe/Prague`
* `CONNECT_GLOOKO_TIMEZONE_OFFSET=0`
* `CONNECT_GLOOKO_DEVICE_ID=` optional stable device identity
* `CONNECT_GLOOKO_SERIAL_NUMBER=` optional stable serial number
* `CONNECT_GLOOKO_WEB_ORIGIN=` optional web origin override for regional/custom hosts
* `CONNECT_GLOOKO_AUTH_MODE=api` optional auth mode: `api`, `v3`, `web`, or `auto`
* `CONNECT_GLOOKO_DATA_MODE=sync` paginated sync feeds (default); `legacy` retains the earlier fetcher
* `CONNECT_GLOOKO_LOOKBACK_DAYS=14` glucose history and initial treatment update window, from 1 to 90 days; changing it backfills the requested glucose window in resumable batches (sync mode)
* `CONNECT_GLOOKO_IMPORT_PROFILE=false` opt in to importing a complete active pump profile; this can change Nightscout's active calculation settings
* `CONNECT_GLOOKO_EXTENDED_BOLUS_DURATION_UNIT=` leave unset unless the device's duration unit is verified; accepts `seconds` or `minutes`
* `CONNECT_GLOOKO_SKIP_ENTRIES=false` set true when another connector already supplies CGM
* `CONNECT_GLOOKO_USE_V3_GRAPH=true` enables the optional graph fallback in **legacy** mode; sync mode manages fallback automatically

By default, `CONNECT_GLOOKO_SERVER` is set to `api.glooko.com` because the
default value for `CONNECT_GLOOKO_ENV` is `default`.
* `CONNECT_GLOOKO_ENV` defaults to `default` (`api.glooko.com`). `us` is an
  alias for `default`; `eu`, `de-fr`, `development`, and `production` select
  `eu.api.glooko.com`, `de-fr.api.glooko.com`, `api.glooko.work`, and
  `externalapi.glooko.com`, respectively.
* `CONNECT_GLOOKO_SERVER` overrides the hostname selected by `CONNECT_GLOOKO_ENV`.
* `CONNECT_GLOOKO_TIMEZONE` defines the IANA timezone used to convert Glooko local wall-clock timestamps, for example `Europe/Prague`. This handles daylight saving time based on each timestamp.
* `CONNECT_GLOOKO_TIMEZONE_OFFSET` defines a fixed offset from UTC in hours and is retained for backward compatibility. `CONNECT_GLOOKO_TIMEZONE` takes precedence when both are configured; a value that is not a number of hours from -14 to 14 (for example `PST`) is refused unless `CONNECT_GLOOKO_TIMEZONE` is set.

If both, `CONNECT_GLOOKO_SERVER` and `CONNECT_GLOOKO_ENV` are set, only
`CONNECT_GLOOKO_SERVER` will be used.

The default sync mode exhausts Glooko's paginated feeds for CGM, meter readings,
boluses, delivered/temporary/suspended basal, foods, injection records, notes,
exercise, pump events and alarms. It supplements those with v3 pump-mode
intervals and uses v3 graph CGM as a fallback. Clinical timestamps use the
configured timezone; regional server selection remains explicit and independent
of timezone. See [mapping, safeguards and limitations](docs/glooko-sync.md).
Automated-delivery, maximum-delivery and pause intervals are displayed using
Nightscout's existing duration notes. They are historical annotations, not basal
rates, live pump status or alerts; they do not change calculated insulin doses.

`CONNECT_GLOOKO_AUTH_MODE=web` uses Glooko's web sign-in form with CSRF
token handling; `v3` uses the JSON v3 sign-in followed by a session-user lookup.
The v3 flow is adapted from [Nocturne's Glooko connector](https://github.com/nightscout/nocturne/tree/main/src/Connectors/Nocturne.Connectors.Glooko).
`auto` tries API login first, then JSON v3 on HTTP 422, then the legacy web form
only if v3 also returns 422. Authentication failures (401/403) are not retried
through other login methods. The legacy web form returned 422 for the live
de-fr sample; `api` and `v3` worked.
The CGM fallback uses `cgmHigh`, `cgmNormal`, and `cgmLow` with the same
authenticated session cookie. Authentication, throttling, server errors,
malformed pages and stalled pagination fail the frame. Optional feeds rejected
with 404/422 are reported as unavailable, not silently described as successful.

For a read-only check against a real account, see the
[Glooko integration test plan](docs/glooko-live-test-plan.md). The probe fetches
and transforms one frame in memory without writing to Nightscout; use an
ignored `.env.local` file for credentials and never commit it.
The same test plan describes the explicitly opted-in multi-account runner for
full REST and plugin writes to a disposable local Nightscout database.

### Libre Link Up
To synchronize from Libre Link Up use the following variables.
* `CONNECT_SOURCE=linkup`
* `CONNECT_LINK_UP_USERNAME=`
* `CONNECT_LINK_UP_PASSWORD=`

By default, `CONNECT_LINK_UP_SERVER` is set to `api-eu.libreview.io` because the
default value for `CONNECT_LINK_UP_REGION` is `EU`.
Other available values for `CONNECT_LINK_UP_REGION`:
  * `US`, `EU`, `EU2`, `GB`, `UK`, `DE`, `FR`, `JP`, `AP`, `AU`, `AE`, `CA`, `CN`, `LA`, `RU`
  * `GB` and `UK` select the same server as `EU2`. Use `EU2` for UK accounts.
* `CONNECT_LINK_UP_SERVER` may be used to override the region mapping with an
  explicit LibreView API host.
* If neither region nor server is set, the existing `EU` starting endpoint is
  preserved. `CONNECT_TIMEZONE` does not change LibreLinkUp routing or validate
  the account's region. Shared timezone-based configuration across data sources
  is deferred to a separate change, retaining existing regional/server overrides.
  Abbott's account-region redirects are followed and log the explicit region
  setting to use next time. Glucose timestamps are unchanged.
* `CONNECT_LINK_UP_VERSION` and `CONNECT_LINK_UP_PRODUCT` may be used when
  LibreLinkUp requires a newer client version or product identifier. The defaults
  are version `4.16.0` and product `llu.ios`; `llu.android` can be selected
  explicitly if needed for an account.

Login follows a supported region redirect from LibreLinkUp. If a login requires
an account action, such as accepting updated terms, sign in to the official
LibreLinkUp app and complete it there before restarting the connector. The
connector does not accept terms by default. Set `CONNECT_LINK_UP_AUTO_ACCEPT_TERMS=true`
only if you want it to accept supported terms (`tou` or `pp`) on your behalf.
Other account actions still require the official app. Continue steps are capped.

A `429` response waits for the next scheduled cycle rather than making immediate
retries. This applies to login, account connections and graph requests, including
`status: 429` lockouts inside a successful HTTP response. Consecutive `429`
responses add up to 15 minutes of delay on top of the polling interval. A
`Retry-After` header or response lockout duration is respected within that limit.
Repeated throttling also
adds one minute to later polls for 15 minutes. Set
`CONNECT_LINK_UP_STARTUP_JITTER_MS` (0–300000) and
`CONNECT_LINK_UP_INTERVAL_JITTER_MS` (0–30000) to spread requests from multiple
connectors. Both default to zero.

For folks connected to many patients, you can provide the patient ID by setting
the `CONNECT_LINK_UP_PATIENT_ID` variable.

Optionally, you can override the default 5-minute refresh interval by providing
`CONNECT_LINK_UP_INTERVAL` as an integer from 1 to 60 representing minutes.
For other request failures, `CONNECT_LINK_UP_MAX_RETRIES` controls retries within
one cycle (0–5, default 2); `CONNECT_LINK_UP_RETRY_INTERVAL_MS` controls the delay
between them (1000–900000, default 150000). These settings never enable immediate
429 retries. `CONNECT_LINK_UP_REQUEST_TIMEOUT_MS` bounds each source request
(1000–120000, default 30000), allowing polling to recover from stalled requests.
The polling loop runs one cycle at a time and resumes when a delayed timer runs;
it does not need the standalone uploader's missed-cron-execution handler.

`CONNECT_LINK_UP_PROXY` can be `env` (the default, using standard proxy
environment variables), `direct` (ignoring them), or an HTTP(S) proxy URL.
Proxy credentials in the URL are passed to the proxy and should be kept private.
`CONNECT_LINK_UP_STEALTH_TLS=true` optionally changes the order of Node's default
TLS cipher offers, following the related v4 clients. It applies to direct HTTPS
and proxy tunnels, preserves certificate verification, and requires TLS 1.2 or
newer. It is off by default and cannot guarantee recovery from an Abbott lockout.

Set `CONNECT_LINK_UP_SENSOR_INFO=true` to add sensor details to glucose entries
and upload a `Sensor Start` treatment and LibreLinkUp device status. This is off
by default. The treatment includes the sensor serial number; the device status
contains hashes of sensor and device IDs. Existing sensor starts and statuses
are checked on startup so a repeated graph does not create duplicate records.
Sensor details include activation, age, warmup, state and patch type. Device
details include app version, upload time, alarm settings and thresholds. For the
current glucose reading, conflicting connection/active-sensor metadata produces
a `sensorInfo.error` instead of assigning a sensor; the glucose still uploads.

LibreLinkUp uploads graph readings and the current glucose item to avoid the
historical graph delay. After a gap, it replays the history returned by the graph
endpoint. That endpoint has no requested date range, so older readings outside
its returned window cannot be recovered by this connector. Nightscout duplicate
handling is relied on for overlap.

### Minimed Carelink

To synchronize from Medtronic Minimed Carelink, set the following
environment variables.
* `CONNECT_SOURCE=minimedcarelink`
* `CONNECT_CARELINK_USERNAME`
* `CONNECT_CARELINK_PASSWORD`
* `CONNECT_CARELINK_REGION` Either `eu` to set `CONNECT_CARELINK_SERVER` to
  `carelink.minimed.eu` or `us` to use `carelink.minimed.com`.

For folks using the new Many to Many feature, please provide the username of the
patient to follow using `CONNECT_CARELINK_PATIENT_USERNAME` variable.

### Tidepool

* [ ] TODO

### Tandem

* [ ] TODO

## History

Initially there was `share2nightscout-bridge`, then
[`minimed-connect-to-nightscout`](https://github.com/nightscout/minimed-connect-to-nightscout).
The `request` library was deprecated in February, 2020, and Nightscout needs to
adapt by using currently maintained and supported dependencies.  The initial
goal is to help deprecate `share2nightscout-bridge` and use currently supported
dependencies.
Now there are more:
* https://github.com/burnedikt/diasend-nightscout-bridge
* https://github.com/jpollock/glooko2nightscout-bridge
* https://github.com/timoschlueter/nightscout-librelink-up
* https://github.com/jwoglom/tconnectsync
* https://github.com/skalahonza/TidepoolToNightScoutSync

This module should be sufficient to replace `share2nightscout-bridge` as an
initial minimum viable project.  There are a few minor enhancements to help
encourage migration away from `share2nightscout-bridge`:
* Less latency: new glucose fetches will be tightly aligned to the previous glucose reading.
  In most cases, new glucose readings will be produced within 30 seconds.
* Safe retries: There is an exponential backoff system to help prevent locking
  your account if the password changes.  Each retry will take a much longer
  amount of time.
* Safe community: There are now randomization behaviors to prevent tragedy of
  the commons from occurring.  These features help spread the load to avoid
  accidentally overwhelming vendor servers.
