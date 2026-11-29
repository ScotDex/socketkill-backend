const r2 = require('../network/r2Writer');

const KEY_PREFIX = 'bombeldo/totals';
const months = new Map();
let writeQueue = Promise.resolve();

async function loadMonth(month) {
    if (months.has(month)) return months.get(month);
    const existing = await r2.getStrict(`${KEY_PREFIX}/${month}.json`);
    const doc = existing?.kills ? existing : { month, kills: {} };
    months.set(month, doc);
    return doc;
}

function record(killmail, names, isDeath) {
    if (!Number.isFinite(names.rawValue) || !killmail.killmail_time) {
        console.error(`[BOMBELDO TOTALS] Bad input for kill ${killmail.killmail_id}, skipped`);
        return;
    }
    const month = killmail.killmail_time.slice(0, 7);

        writeQueue = writeQueue
        .then(async () => {
            const doc = await loadMonth(month);
            const id = String(killmail.killmail_id);
            if (doc.kills[id]) return;
            doc.kills[id] = { value: names.rawValue, isDeath };
            const ok = await r2.put(`${KEY_PREFIX}/${month}.json`, doc);
            if (!ok) throw new Error('R2 put returned false');
        })
        .catch(err => console.error(
            `[BOMBELDO TOTALS] Failed for kill ${killmail.killmail_id}: ${err.message}`));
}

async function getMonth(month) {
    if (months.has(month)) return months.get(month);
    return r2.getStrict(`${KEY_PREFIX}/${month}.json`);
}

module.exports = { record, getMonth };
