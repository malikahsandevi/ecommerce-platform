// Starts (or adopts) the replica-set MongoDB the suites run against and
// records how to reach it in a state file the per-file setup reads.
// See jest.config.js for the strategy order.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');

const STATE_FILE = path.join(os.tmpdir(), 'ecom-jest-mongo-state.json');

const freePort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
    });
    srv.on('error', reject);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startLocalMongod(binary) {
    const port = await freePort();
    // dbpath on a REAL disk (not /tmp — on this VM /tmp is a small tmpfs
    // that WiredTiger fills instantly). Cleaned up by globalTeardown.
    const scratchRoot = path.join(__dirname, '..', '.jest-mongo');
    fs.mkdirSync(scratchRoot, { recursive: true });
    const dbpath = fs.mkdtempSync(path.join(scratchRoot, 'db-'));
    const logpath = path.join(dbpath, 'mongod.log');
    execFileSync(binary, [
        '--dbpath', dbpath,
        '--port', String(port),
        '--bind_ip', '127.0.0.1',
        '--replSet', 'rstest',
        '--fork', '--logpath', logpath,
    ], { stdio: 'inherit' });

    const { MongoClient } = require('mongodb');
    let primary = false;
    for (let attempt = 0; attempt < 90 && !primary; attempt += 1) {
        let client;
        try {
            client = new MongoClient(`mongodb://127.0.0.1:${port}/admin?directConnection=true`);
            await client.connect();
            try {
                await client.db().admin().command({
                    replSetInitiate: { _id: 'rstest', members: [{ _id: 0, host: `127.0.0.1:${port}` }] },
                });
            } catch (e) {
                if (!/already initialized/i.test(e.message)) throw e;
            }
            for (let i = 0; i < 40 && !primary; i += 1) {
                const hello = await client.db().admin().command({ hello: 1 });
                if (hello.isWritablePrimary) primary = true;
                else await sleep(500);
            }
        } catch {
            await sleep(500);
        } finally {
            if (client) await client.close().catch(() => {});
        }
    }
    if (!primary) throw new Error('Local mongod replica set never became primary');
    return { base: `mongodb://127.0.0.1:${port}/?replicaSet=rstest`, port, dbpath };
}

module.exports = async () => {
    if (process.env.MONGO_URI) {
        fs.writeFileSync(STATE_FILE, JSON.stringify({ base: process.env.MONGO_URI, external: true }));
        return;
    }
    const localBin = path.resolve(__dirname, '..', '..', '..', '..', '.localdb', 'mongod');
    if (fs.existsSync(localBin)) {
        const state = await startLocalMongod(localBin);
        fs.writeFileSync(STATE_FILE, JSON.stringify(state));
        global.__ECOM_JEST_MONGO__ = state;
        return;
    }
    // CI / fresh machines: mongodb-memory-server replica set.
    const { MongoMemoryReplSet } = require('mongodb-memory-server');
    const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    global.__ECOM_JEST_REPLSET__ = replSet;
    fs.writeFileSync(STATE_FILE, JSON.stringify({ base: replSet.getUri(), memory: true }));
};
