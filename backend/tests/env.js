// Runs in every test worker BEFORE the test file (and therefore before
// app.js is required), so the backend reads test-only configuration.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jest-test-secret-do-not-use-in-prod';
