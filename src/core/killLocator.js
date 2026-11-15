const r2 = require("../network/r2Writer");
const hashCache = require("../state/hashCache");
const hashIndex = require("../state/hashIndex");
const killmailCache = require("../state/killmailCache");
const helpers = require("./helpers");
const archiveStore = require("./archiveStore");

async function findKillLocally(id) {
  if (hashCache.get(id)) {
    return { date: helpers.todayUTC(), hash: null };
  }

  const km = await r2.get(`killmails/${id}.json`).catch(() => null);
  if (km?.killmail_time) {
    const date = km.killmail_time.slice(0, 10);
    console.log(`[KILL API] DIRECT date for ${id}: ${date}`);
    return { date, hash: null };
  }

  const idxHash = await hashIndex.getHashById(id);
  if (idxHash) {
    try {
      const kmIdx = await killmailCache.get(id, idxHash);
      if (kmIdx?.killmail_time) {
        const date = kmIdx.killmail_time.slice(0, 10);
        console.log(`[KILL API] INDEX date for ${id}: ${date}`);
        return { date, hash: idxHash };
      }
    } catch (err) {
      console.warn(
        `[KILL API] Index hash unresolvable for ${id}: ${err.message}`,
      );
    }
  }

  return null;
}


async function recoverFromArchive(id) {
  const hash = await archiveStore.getArchivedHash(id);
  if (!hash) return null;

  try {
    const km = await killmailCache.get(id, hash);
    if (!km?.killmail_time) return null;
    const date = km.killmail_time.slice(0, 10);
    console.log(`[KILL API] Archive recovered ${id}, date=${date}`);
    return { date, hash };
  } catch (err) {
    console.warn(`[KILL API] Archive hash unresolvable for ${id}: ${err.message}`);
    return null;
  }
}

async function recoverOldKill(id) {
  const found = await recoverFromArchive(id);
  if (found) return found;
  console.log(`[KILL API] Archive miss ${id}`);
  return { error: "Kill not found in archive." };
}

module.exports = { findKillLocally, recoverFromArchive, recoverOldKill };