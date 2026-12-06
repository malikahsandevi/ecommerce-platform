const fs = require('fs');
const os = require('os');
const path = require('path');

const STATE_FILE = path.join(os.tmpdir(), 'ecom-jest-mongo-state.json');

module.exports = async () => {
    if (global.__ECOM_JEST_REPLSET__) {
        await global.__ECOM_JEST_REPLSET__.stop().catch(() => {});
    }
    let state = null;
    try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* none */ }
    if (state && state.port) {
        try {
            const { MongoClient } = require('mongodb');
            const client = new MongoClient(`mongodb://127.0.0.1:${state.port}/admin?directConnection=true`);
            await client.connect();
            await client.db().admin().command({ shutdown: 1 }).catch(() => {});
            await client.close().catch(() => {});
        } catch { /* already down */ }
    }
    if (state && state.dbpath) {
        try { fs.rmSync(state.dbpath, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(STATE_FILE); } catch { /* none */ }
};
