'use strict';

// Private connector bookkeeping, not a pump/current-health status. Persist only
// after the corresponding clinical writes succeed. Keep one record per owner.
const DEVICE = 'nightscout-connect-glooko-sync';
// Nightscout before 15.0.9 refuses a longer list of ids in a query string.
const REMOVE_AT_ONCE = 20;
const epoch = '1970-01-01T00:00:00.000Z';
const find = (owner) => ({
  device: DEVICE,
  created_at: { $gte: epoch },
  ...(owner ? { 'glookoSyncState.owner': owner } : {})
});
function valid(state) {
  return (
    state?.version === 1 &&
    /^[a-f0-9]{64}$/.test(state.owner || '') &&
    state.cursors &&
    typeof state.cursors === 'object'
  );
}
// Rows come newest first, so the first of an owner is the one that counts. Old
// ones can pile up, for example copied from a followed site: never a reason to stop.
async function load(list) {
  const rows = await list({ find: find(), count: 100 });
  const states = {};
  for (const row of rows) {
    const state = row.glookoSyncState;
    if (valid(state) && !states[state.owner]) states[state.owner] = state;
  }
  return states;
}
async function save(state, list, create, remove) {
  if (!state) return;
  if (!valid(state)) throw new Error('GLOOKO_INVALID_CHECKPOINT');
  const query = find(state.owner);
  const previous = await list({ find: query, count: 100 });
  const unchanged =
    JSON.stringify(previous[0]?.glookoSyncState) === JSON.stringify(state);
  if (!unchanged) {
    const latest = Date.parse(previous[0]?.created_at) || 0;
    await create([
      {
        device: DEVICE,
        created_at: new Date(Math.max(Date.now(), latest + 1)).toISOString(),
        glookoSyncState: state
      }
    ]);
  }
  const obsolete = (unchanged ? previous.slice(1) : previous)
    .map((r) => r._id)
    .filter(Boolean)
    .slice(0, REMOVE_AT_ONCE);
  if (obsolete.length) await remove({ find: { ...query, _id: { $in: obsolete } } });
}
// Old records that cannot be removed do no harm, and the data is stored by
// then. A poll that failed here would read the same data again and again.
function lenient(remove, log) {
  let told = false;
  return (params) => remove(params).catch((err) => {
    if (!told) log.error('Old Glooko progress records could not be removed; readings go on', err);
    told = true;
  });
}
module.exports = { DEVICE, load, save, lenient };
