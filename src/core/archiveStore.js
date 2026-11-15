const fs = require("fs/promises");
const hashIndex = require("../state/hashIndex");

const ARCHIVE_DIR = "/archive/hashidx";
const SWITCH_FILE = `${ARCHIVE_DIR}/ENABLED`;
const SWITCH_CHECK_MS = 30_000;

let switchOn = false;
let switchCheckedAt = 0;

async function isEnabled() {
  const now = Date.now();
  if (now - switchCheckedAt < SWITCH_CHECK_MS) return switchOn;
  switchCheckedAt = now;

  const was = switchOn;
  switchOn = await fs.access(SWITCH_FILE).then(() => true, () => false);
  if (switchOn !== was) {
    console.log(`[ARCHIVE] Switch ${switchOn ? "ON" : "OFF"}`);
  }
  return switchOn;
}

async function getArchivedHash(killID) {
  if (!(await isEnabled())) return null;

  const id = Number(killID);
  if (!Number.isInteger(id) || id <= 0) return null;

  const file = `${ARCHIVE_DIR}/${hashIndex.prefixOf(id)}.json`;

  try {
    const bucket = JSON.parse(await fs.readFile(file, "utf8"));
    return bucket[String(id)] ?? null;
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.warn(`[ARCHIVE] Read failed for ${id}: ${err.message}`);
    }
    return null;
  }
}

module.exports = { getArchivedHash };