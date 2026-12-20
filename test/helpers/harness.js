/**
 * Integration-test harness. Provides:
 *
 *   - `getApp()` — the app built with the test session secret, listening on
 *     127.0.0.1 (pass it to supertest). First call runs migrations against
 *     TEST_DATABASE_URL.
 *   - `getAgent()` — a supertest agent that shares a cookie jar across calls
 *     so login-then-request flows work.
 *   - `resetDb()` — truncates all data tables; call before each test.
 *   - `closePool()` — close the DB pool at the end of the run.
 *
 * Environment: TEST_DATABASE_URL must point at a Postgres the tests can
 * write to and wipe. Defaults to the docker-compose.test.yml container
 * (see that file for the exact URL). Setting DATABASE_URL to the same value
 * happens automatically before src/db/database.js is imported, so
 * production code paths connect to the test DB without knowing they're
 * being tested. One test file at a time owns that database: `getApp()` and
 * `resetDb()` first wait for any other test process using it to finish
 * (see `ownDatabase()`).
 */

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ||
  'postgres://postgres:postgres@localhost:5433/rental_test';

// These must be set BEFORE requiring anything that touches the DB or app.
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-not-for-prod';
// Silence Passport when no Google OAuth env vars are present.
process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'test-client-id';
process.env.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || 'test-client-secret';
// Fixed webhook secret for tests so the value is known to every test file.
process.env.WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'test-webhook-secret';
// Provide a fake Smoobu key so getApiKeyForUser's env-var fallback succeeds.
// The Smoobu HTTP client itself is stubbed via test/helpers/mock-smoobu.js,
// so this value is never actually used to hit smoobu.com.
process.env.SMOOBU_API_KEY = process.env.SMOOBU_API_KEY || 'test-smoobu-key';

const http = require('http');
const request = require('supertest');
const { Client } = require('pg');
const { pool } = require('../../src/db/database');
const { runMigrations } = require('../../src/db/migrations');
const { buildApp } = require('../../src/app');

// Auto-install Smoobu + WhatsApp stubs the moment the harness is imported,
// so no integration test can accidentally hit smoobu.com or send a real
// WhatsApp message. Individual tests can still inspect state via
// `mockSmoobu.setBookings(...)` and `mockWhatsapp.sent`.
require('./mock-smoobu');
require('./mock-whatsapp');

/**
 * Every test truncates the whole database before it runs (`resetDb`), so
 * two test processes on the same database wipe each other's rows halfway
 * through a test: a token issued a moment ago is gone when it is used, a
 * property just seeded is "not found". `--test-concurrency=1` keeps one
 * `npm test` to a file at a time, but nothing stopped a second run — another
 * worktree, another terminal, CI on the same host — from sharing
 * TEST_DATABASE_URL. So each test process holds a Postgres advisory lock on
 * its database for as long as it runs: a second process waits for the first
 * file to finish instead of truncating under it. The lock is per database,
 * so runs on different databases never wait on each other, and it goes with
 * the connection, so a crashed run cannot leave it held.
 */
const LOCK_SQL = "SELECT pg_advisory_lock(hashtext('my-rental-tool integration tests'))";
const TRY_LOCK_SQL = "SELECT pg_try_advisory_lock(hashtext('my-rental-tool integration tests')) AS ok";
const LOCK_WAIT = '5min';
let lockClient = null;
let owned = null;

function ownDatabase() {
  if (!owned) {
    owned = (async () => {
      lockClient = new Client({ connectionString: TEST_DATABASE_URL });
      lockClient.on('error', (err) => console.error('[harness] lost the test-database lock:', err.message));
      await lockClient.connect();
      if ((await lockClient.query(TRY_LOCK_SQL)).rows[0].ok) return;
      const db = new URL(TEST_DATABASE_URL).pathname.slice(1);
      console.error(`[harness] another test run is using database "${db}"; waiting for it (up to ${LOCK_WAIT}). Set TEST_DATABASE_URL to a database of your own to run alongside it.`);
      await lockClient.query(`SET lock_timeout = '${LOCK_WAIT}'`);
      await lockClient.query(LOCK_SQL);
    })();
  }
  return owned;
}

/**
 * The app, already listening on 127.0.0.1, for supertest to call.
 *
 * Handed the bare Express app, supertest starts a server per request with
 * `listen(0)` — every interface — and then calls `127.0.0.1:<that port>`. On
 * macOS another program can already hold that same port on 127.0.0.1 alone
 * (the Claude desktop app, Orca and others keep local servers there), and the
 * more specific address wins: the request goes to that program, not to the
 * app under test. That was the "404 not found" and the stray 401/403s seen
 * in the MCP sign-in tests. Listening on 127.0.0.1 ourselves means the port
 * is free on exactly the address supertest calls, and it is one server for
 * the whole file instead of one per request.
 */
let cachedApp = null;
let server = null;

async function getApp() {
  if (cachedApp) return cachedApp;
  await ownDatabase();
  await runMigrations();
  const app = buildApp({
    sessionSecret: process.env.SESSION_SECRET,
    // A single test file can easily exceed the production 20 req / 15 min
    // auth limit. Rate limiting itself is covered by a dedicated test.
    disableRateLimits: true,
  });
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  cachedApp = server;
  return cachedApp;
}

async function getAgent() {
  const app = await getApp();
  return request.agent(app);
}

/**
 * TRUNCATE every table in the public schema. Discovers the tables at call
 * time so the harness doesn't need updating as the schema evolves.
 * CASCADE handles foreign keys; RESTART IDENTITY resets sequence values so
 * IDs are stable across tests.
 */
async function resetDb() {
  await ownDatabase();
  const { rows } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
  );
  if (rows.length === 0) return;
  const tableList = rows.map((r) => `"${r.tablename}"`).join(', ');
  await pool.query(`TRUNCATE TABLE ${tableList} RESTART IDENTITY CASCADE`);
}

async function closePool() {
  if (server) server.close();
  await pool.end();
  if (lockClient) await lockClient.end(); // releases the lock
}

module.exports = {
  getApp,
  getAgent,
  resetDb,
  closePool,
  TEST_DATABASE_URL,
  WEBHOOK_SECRET: process.env.WEBHOOK_SECRET,
};
