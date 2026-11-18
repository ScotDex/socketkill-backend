// SDE sync — reads CCP's SDE REST API (sde.evetech.net) and writes the
// derived sde:* keys to Cloudflare KV. Same keys and shapes as the old
// zip-based sync, so nothing that reads them needs to change.

const readline = require('node:readline');
const { Readable } = require('node:stream');

const SDE_INDEX_URL = 'https://sde.evetech.net/tranquility/latest/';

const CF_TOKEN = process.env.CF_API_TOKEN;
const CF_ACCOUNT = process.env.CF_ACCOUNT_ID;
const CF_NAMESPACE = process.env.CF_KV_NAMESPACE_ID;

if (!CF_TOKEN || !CF_ACCOUNT || !CF_NAMESPACE) {
  console.error('Missing required env vars: CF_API_TOKEN, CF_ACCOUNT_ID, CF_KV_NAMESPACE_ID');
  process.exit(1);
}

const TABLES = ['mapSolarSystems', 'mapRegions', 'types', 'groups', 'categories'];

const POCHVEN_REGION_NAME = 'Pochven';
const POCHVEN_EXTRA_SYSTEM_IDS = new Set([32000058, 32000012, 32000049, 32000123, 32000074, 32000102]);

const VICTIM_CATEGORIES = new Set([
  6,   // Ship
  22,  // Deployable
  23,  // Starbase
  40,  // Sovereignty Structures
  46,  // Orbitals
  65,  // Structure
  87,  // Fighter
  11,  // Entity — NPC ships.
]);
const ITEM_CATEGORIES = new Set([7, 18]); // Modules + Drones

// Bumped from 6: forces one full rebuild on the first run of this version.
const SCHEMA_VERSION = 7;

// Safety floors, ~5-10% under the counts from release 20261118T112246Z.
const MIN_COUNTS = { systems: 8000, regions: 100, groups: 1500, categories: 40, ships: 8000, items: 4500 };
const MAX_MISSING_RATIO = 0.01;

// ─── KV ───────────────────────────────────────────────────────────────────

const KV_BASE = `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/storage/kv/namespaces/${CF_NAMESPACE}`;
const authHeader = { Authorization: `Bearer ${CF_TOKEN}` };

async function kvGet(key) {
  const res = await fetch(`${KV_BASE}/values/${encodeURIComponent(key)}`, { headers: authHeader });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`KV GET ${key} failed: ${res.status}`);
  return await res.text();
}

async function kvPut(key, value) {
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  const res = await fetch(`${KV_BASE}/values/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: { ...authHeader, 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`KV PUT ${key} failed: ${res.status} ${text}`);
  }
  console.log(`  ✓ wrote sde:${key.replace(/^sde:/, '')} (${(body.length / 1024).toFixed(1)} KB)`);
}

// ─── SDE REST API ─────────────────────────────────────────────────────────

async function fetchIndex() {
  const res = await fetch(SDE_INDEX_URL);
  if (!res.ok) throw new Error(`SDE index failed: ${res.status}`);
  const index = await res.json();
  if (!index.release || !index.tables) throw new Error('SDE index is missing release or tables');
  return index;
}

// Every URL comes from the index, so all tables are read from one release.
function tableInfo(index, name) {
  const t = index.tables[name];
  if (!t || !t.version || !t.jsonl || !t.jsonl.url) {
    throw new Error(`SDE index has no usable entry for table: ${name}`);
  }
  return { version: t.version, url: t.jsonl.url };
}

async function* streamTable(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed: ${res.status}`);
  const input = Readable.fromWeb(res.body);
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      yield JSON.parse(trimmed);
    }
  } finally {
    rl.close();
    input.destroy();
  }
}

// ─── Transform ────────────────────────────────────────────────────────────

function getName(field) {
  if (typeof field === 'string') return field;
  if (field && typeof field === 'object') return field.en ?? null;
  return null;
}

const METRES_PER_LY = 9.4607e15;
function toLY(metres) {
  if (typeof metres !== 'number') return null;
  return Math.round((metres / METRES_PER_LY) * 1e4) / 1e4;
}

function classifySpace(id, regionID, security, pochvenRegionId) {
  if (id >= 31000000 && id < 32000000) return 'wh';
  if (regionID === pochvenRegionId || POCHVEN_EXTRA_SYSTEM_IDS.has(id)) return 'pochven';
  if (security == null) return 'unknown';
  if (security >= 0.5) return 'high';
  if (security >= 0.1) return 'low';
  return 'null';
}

async function buildRegions(rows) {
  const out = {};
  for await (const row of rows) {
    if (typeof row.regionID !== 'number') continue;
    out[row.regionID] = { name: getName(row.name) };
  }
  return out;
}

async function buildSystems(rows, pochvenRegionId) {
  const out = {};
  for await (const row of rows) {
    const id = row.solarSystemID;
    if (typeof id !== 'number') continue;
    const pos = row.position ?? null;
    out[id] = {
      name: getName(row.name),
      regionID: row.regionID ?? null,
      security: row.securityStatus ?? null,
      space: classifySpace(id, row.regionID, row.securityStatus, pochvenRegionId),
      x: toLY(pos?.x),
      y: toLY(pos?.y),
      z: toLY(pos?.z),
    };
  }
  return out;
}

async function buildGroups(rows) {
  const out = {};
  for await (const row of rows) {
    if (typeof row.groupID !== 'number') continue;
    out[row.groupID] = { name: getName(row.name), categoryID: row.categoryID };
  }
  return out;
}

async function buildCategories(rows) {
  const out = {};
  for await (const row of rows) {
    if (typeof row.categoryID !== 'number') continue;
    out[row.categoryID] = { name: getName(row.name) };
  }
  return out;
}

// One pass over types (the biggest table) fills both ships and items.
async function buildTypes(rows, groups) {
  const ships = {};
  const items = {};
  const tally = {};
  for await (const row of rows) {
    const id = row.typeID;
    if (typeof id !== 'number') continue;
    const group = groups[row.groupID];
    if (!group) continue;
    if (VICTIM_CATEGORIES.has(group.categoryID)) {
      tally[group.categoryID] = (tally[group.categoryID] ?? 0) + 1;
      ships[id] = { name: getName(row.name), groupID: row.groupID };
    } else if (ITEM_CATEGORIES.has(group.categoryID)) {
      items[id] = { name: getName(row.name), groupID: row.groupID };
    }
  }
  console.log('  victim types by category:', tally);
  return { ships, items };
}

// ─── Checks ───────────────────────────────────────────────────────────────

function checkOutputs(outputs) {
  const problems = [];
  for (const [name, min] of Object.entries(MIN_COUNTS)) {
    const entries = Object.values(outputs[name] ?? {});
    if (entries.length < min) problems.push(`${name}: ${entries.length} entries, expected at least ${min}`);
    const noName = entries.filter((e) => !e.name).length;
    if (entries.length && noName / entries.length > MAX_MISSING_RATIO) {
      problems.push(`${name}: ${noName} of ${entries.length} entries have no name`);
    }
  }
  const systems = Object.values(outputs.systems ?? {});
  const noCoords = systems.filter((s) => typeof s.x !== 'number').length;
  if (systems.length && noCoords / systems.length > MAX_MISSING_RATIO) {
    problems.push(`systems: ${noCoords} of ${systems.length} have no coordinates`);
  }
  return problems;
}

// ─── Main ─────────────────────────────────────────────────────────────────

async function main() {
  console.log('Fetching stored sde:meta…');
  const storedRaw = await kvGet('sde:meta');
  const stored = storedRaw ? JSON.parse(storedRaw) : null;
  console.log(`  stored: release=${stored?.release ?? '(none)'}, build=${stored?.buildNumber ?? '(none)'}`);

  console.log(`Checking ${SDE_INDEX_URL}…`);
  const index = await fetchIndex();
  const tables = Object.fromEntries(TABLES.map((name) => [name, tableInfo(index, name)]));
  const tableVersions = Object.fromEntries(TABLES.map((name) => [name, tables[name].version]));
  console.log(`  latest: release=${index.release}, build=${index.buildNumber}`);

  const unchanged = stored
    && stored.schemaVersion === SCHEMA_VERSION
    && TABLES.every((name) => stored.tableVersions?.[name] === tableVersions[name]);
  if (unchanged) {
    console.log('Tables unchanged. Nothing to do.');
    return;
  }

  console.log('Transforming…');
  const regions = await buildRegions(streamTable(tables.mapRegions.url));
  const pochvenId = Object.keys(regions).find((id) => regions[id].name === POCHVEN_REGION_NAME);
  if (!pochvenId) throw new Error(`Region "${POCHVEN_REGION_NAME}" not found in mapRegions`);
  const pochvenRegionId = Number(pochvenId);
  const systems = await buildSystems(streamTable(tables.mapSolarSystems.url), pochvenRegionId);
  const pochvenCount = Object.values(systems).filter((s) => s.space === 'pochven').length;
  console.log(`  pochven: region ${pochvenRegionId}, ${pochvenCount} systems`);
  const groups = await buildGroups(streamTable(tables.groups.url));
  const categories = await buildCategories(streamTable(tables.categories.url));
  const { ships, items } = await buildTypes(streamTable(tables.types.url), groups);

  const outputs = { systems, regions, groups, categories, ships, items };
  for (const [name, data] of Object.entries(outputs)) {
    console.log(`  ${name}: ${Object.keys(data).length}`);
  }

  const problems = checkOutputs(outputs);
  if (problems.length) {
    console.error('Checks failed, nothing written:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  if (process.env.DRY_RUN) { console.log('DRY_RUN: skipping KV writes'); return; }

  // Data first, meta last: if a write fails part-way, meta still holds the
  // old versions and the next run rebuilds everything.
  console.log('Writing to KV…');
  for (const [name, data] of Object.entries(outputs)) {
    await kvPut(`sde:${name}`, data);
  }

  await kvPut('sde:meta', {
    release: index.release,
    buildNumber: index.buildNumber,
    releaseDate: index.releaseDate,
    tableVersions,
    schemaVersion: SCHEMA_VERSION,
    lastSyncedAt: new Date().toISOString(),
  });

  console.log(`Sync complete. ${stored?.release ?? stored?.buildNumber ?? '(none)'} → ${index.release}.`);
}

main().catch((err) => {
  console.error('SDE sync failed:', err);
  process.exit(1);
});