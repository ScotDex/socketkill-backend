

const hashCache = require("../state/hashCache");
const hashIndex = require("../state/hashIndex");
const archiveStore = require("./archiveStore");


const RECENT_ID_SPAN = 800_000;


function isRecent(id) {
  const newest = hashCache.newestId();
  if (!newest) return false;
  return id >= newest - RECENT_ID_SPAN;
}

async function locateKill(id) {
  const todayHash = hashCache.get(id);
  if (todayHash) return { source: "today", hash: todayHash };

  if (isRecent(id)) {
    const live = await hashIndex.getHashById(id);
    if (live) return { source: "recent", hash: live };
    const backup = await archiveStore.getArchivedHash(id);
    if (backup) return { source: "recent", hash: backup };
    return null;
  }

  const archived = await archiveStore.getArchivedHash(id);
  if (archived) return { source: "archive", hash: archived };
  return null;
}

module.exports = { locateKill };