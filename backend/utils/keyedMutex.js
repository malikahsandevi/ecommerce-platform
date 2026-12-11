// utils/keyedMutex.js — serialize async work per key within this
// process. This is a SECOND line of defence only: every caller also
// uses an atomic database claim (and a transaction where the
// deployment supports one), because a mutex cannot span processes.
// It exists so the standalone-MongoDB fallback path — where no
// multi-document transaction is available — still cannot interleave
// a read-check-write sequence inside one server process.
const tails = new Map();

const runExclusive = (key, work) => {
    const id = String(key);
    const previous = tails.get(id) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    tails.set(id, tail);
    return previous.then(async () => {
        try {
            return await work();
        } finally {
            release();
            if (tails.get(id) === tail) tails.delete(id);
        }
    });
};

module.exports = { runExclusive };
