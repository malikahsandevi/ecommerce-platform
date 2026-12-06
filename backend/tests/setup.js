// Per-test-file database: connects mongoose to this file's OWN database
// on the shared replica set, drops it, and seeds it. The Express app is
// required lazily by helpers AFTER this connection exists — app.js's
// per-request connectDB() then reuses this same mongoose connection.
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const seed = require('./seed');

const STATE_FILE = path.join(os.tmpdir(), 'ecom-jest-mongo-state.json');

beforeAll(async () => {
    const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    const testName = path.basename(expect.getState().testPath).replace(/[^a-z0-9]/gi, '');
    const dbName = `jest_${testName}`;
    process.env.MONGO_URI = state.base;
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    // runtimeAdapters: mongodb driver 7.x loads its `os` adapter via a
    // dynamic import() that Jest's VM sandbox blocks (the handshake
    // then sends empty client metadata and the server refuses it).
    // Handing the driver the os module directly is the supported
    // override and changes nothing outside the test process.
    await mongoose.connect(state.base, { dbName, runtimeAdapters: { os: require('os') } });
    await mongoose.connection.dropDatabase();
    // Mongoose builds schema indexes (incl. the unique slug/SKU indexes)
    // asynchronously via Model.init(); a freshly connected app races
    // ahead of them. Production databases already carry the indexes —
    // await init here so the suite tests the API against the same
    // indexed state production runs with.
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    global.__SEED__ = await seed();
});

afterAll(async () => {
    try { await mongoose.connection.dropDatabase(); } catch { /* ignore */ }
    await mongoose.disconnect();
});
