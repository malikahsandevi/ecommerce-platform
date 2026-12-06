// Phase C (C6) — backend automated tests.
// DB strategy: tests are self-contained. Jest globalSetup starts a
// single-node MongoDB REPLICA SET (order creation uses transactions):
//   1. MONGO_URI env set        -> use it as-is (CI can provide one).
//   2. Local portable mongod at ../../../.localdb/mongod (dev machines).
//   3. mongodb-memory-server replica set (downloads a binary; CI path).
// Every test FILE gets its own database (see tests/setup.js), so files
// are independent; --runInBand keeps the shared mongod uncontended.
module.exports = {
    testEnvironment: 'node',
    roots: ['<rootDir>/tests'],
    globalSetup: '<rootDir>/tests/globalSetup.js',
    globalTeardown: '<rootDir>/tests/globalTeardown.js',
    setupFiles: ['<rootDir>/tests/env.js'],
    setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
    testTimeout: 90000,
};
