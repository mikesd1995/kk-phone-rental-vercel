'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SQL_PATH = path.join(ROOT, 'supabase', 'kk_admin_pin_rate_limit_v1.sql');
const VERIFY_PATH = path.join(ROOT, 'supabase', 'kk_admin_pin_rate_limit_catalog_verify.sql');
const ADMIN_SESSION_PATH = path.join(ROOT, 'server', 'admin-session.js');

const healthHandler = require(path.join(ROOT, 'api', 'kk-intelligence-health.js'));

test('supabase/kk_admin_pin_rate_limit_v1.sql enforces fail-closed atomic RPC contract matching server/admin-session.js', () => {
  const sql = fs.readFileSync(SQL_PATH, 'utf8');
  const adminSession = fs.readFileSync(ADMIN_SESSION_PATH, 'utf8');

  // Must match RPC name & parameter contract called by server/admin-session.js
  assert.match(adminSession, /\/rest\/v1\/rpc\/kk_admin_pin_attempt_v1/);
  assert.match(sql, /create or replace function public\.kk_admin_pin_attempt_v1\(/i);
  for (const param of ['p_key text', 'p_matched boolean', 'p_limit integer', 'p_window_ms integer', 'p_block_ms integer']) {
    assert.ok(sql.includes(param), `missing RPC parameter: ${param}`);
  }
  assert.match(sql, /\)\s*returns integer/i);

  // Must enforce security invoker, empty search_path, RLS, and service_role-only ACLs
  assert.match(sql, /alter table public\.kk_admin_pin_rate_buckets enable row level security;/i);
  assert.match(sql, /revoke all on table public\.kk_admin_pin_rate_buckets from public, anon, authenticated, service_role;/i);
  assert.match(sql, /grant select, insert, update, delete on table public\.kk_admin_pin_rate_buckets to service_role;/i);
  assert.match(sql, /security invoker/i);
  assert.match(sql, /set search_path = ''/i);
  assert.match(sql, /revoke all on function public\.kk_admin_pin_attempt_v1\(text, boolean, integer, integer, integer\)\s+from public, anon, authenticated, service_role;/i);
  assert.match(sql, /grant execute on function public\.kk_admin_pin_attempt_v1\(text, boolean, integer, integer, integer\)\s+to service_role;/i);

  // Must NOT define any browser RLS policy or grant to anon/authenticated/public
  assert.doesNotMatch(sql, /create\s+policy/i);
  assert.doesNotMatch(sql, /grant\s+[^;]+\s+to\s+(public|anon|authenticated)\b/i);
  assert.doesNotMatch(sql, /security\s+definer/i);

  // Must serialize concurrent per-key attempts and enforce active lockout before p_matched check
  assert.match(sql, /pg_catalog\.pg_advisory_xact_lock\(pg_catalog\.hashtextextended\(p_key,\s*0\)\)/i);
  assert.match(sql, /for update;/i);
  const lockCheckIdx = sql.indexOf('if v_found and v_row.blocked_until is not null then');
  const matchedCheckIdx = sql.indexOf('if p_matched then');
  assert.ok(lockCheckIdx > 0 && matchedCheckIdx > lockCheckIdx, 'active lockout check must run BEFORE p_matched clear branch');

  // Strict HMAC bucket key format validation
  assert.match(sql, /\^kk:admin:pin:v1:\[0-9a-f\]\{64\}\$/);
  assert.match(sql, /raise exception 'ADMIN_PIN_RATE_INVALID';/);
});

test('supabase/kk_admin_pin_rate_limit_catalog_verify.sql is strictly read-only and verifies table/function ACL gates', () => {
  const verifySql = fs.readFileSync(VERIFY_PATH, 'utf8');
  assert.match(verifySql, /begin transaction read only;/i);
  assert.match(verifySql, /rollback;/i);
  const strippedSql = verifySql
    .replace(/--[^\n]*/g, '')
    .replace(/'(?:''|[^'])*'/g, "''");
  assert.doesNotMatch(strippedSql, /\b(insert|update|delete|drop|alter|grant|revoke|truncate)\b/i);
  for (const gate of ['table_rls', 'table_privileges', 'table_public_acl', 'policies', 'functions', 'function_inventory']) {
    assert.ok(verifySql.includes(`-- gate: ${gate}`), `missing verify gate: ${gate}`);
  }
  assert.ok(verifySql.includes('public.kk_admin_pin_attempt_v1(text,boolean,integer,integer,integer)'));
});

test('/api/health checks inspect canonical KK_* env vars, CorePrivacy state, and adminPinRateStore without leaking secrets', async () => {
  const emptyChecks = healthHandler._test.basicHealthChecks({});
  assert.deepEqual(emptyChecks, {
    supabaseConfigured: false,
    privateSheetReaderConfigured: false,
    privateSheetStrict: false,
    adminScriptConfigured: false,
    telegramConfigured: false,
    adminPinRateStore: 'memory'
  });

  const configuredChecks = healthHandler._test.basicHealthChecks({
    KK_CUSTOMER_AUTH_SUPABASE_URL: 'https://example.supabase.co',
    KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_dummy_do_not_leak',
    GOOGLE_SHEET_ID: '12Z3e_T89jVr5tR5_0tEOSRLrarB-s0YwHgUTRQq6SZU',
    KK_CORE_SHEET_REQUIRE_PRIVATE: '1',
    KK_CORE_PRIVATE_TRANSPORT: 'apps-script',
    KK_ADMIN_SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbDummyDeploymentIdForUnitTest/exec',
    KK_ADMIN_API_KEY: 'dummy_admin_api_key_for_unit_test_only',
    KK_CORE_PRIVATE_READ_KEY: 'dummy_private_read_key_at_least_32_chars_long_1234',
    KK_TELEGRAM_BOT_TOKEN: '12345:dummy-tg-token',
    KK_ADMIN_PIN_RATE_STORE: 'supabase'
  });
  assert.deepEqual(configuredChecks, {
    supabaseConfigured: true,
    privateSheetReaderConfigured: true,
    privateSheetStrict: true,
    adminScriptConfigured: true,
    telegramConfigured: true,
    adminPinRateStore: 'supabase'
  });

  const invalidPinStoreChecks = healthHandler._test.basicHealthChecks({
    KK_ADMIN_PIN_RATE_STORE: 'unknown-backend'
  });
  assert.equal(invalidPinStoreChecks.adminPinRateStore, 'invalid');

  // Verify HTTP probe response shape
  const headers = {};
  let body = '';
  const res = {
    statusCode: 0,
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
    end(chunk) { body = String(chunk || ''); }
  };
  await healthHandler({ method: 'GET', url: '/api/kk-intelligence-health?probe=health', query: { probe: 'health' } }, res);
  assert.equal(res.statusCode, 200);
  assert.match(headers['cache-control'], /\bno-store\b/);
  const parsed = JSON.parse(body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.service, 'kk-phone-rental');
  assert.equal(typeof parsed.checks.supabaseConfigured, 'boolean');
  assert.equal(typeof parsed.checks.privateSheetReaderConfigured, 'boolean');
  assert.equal(typeof parsed.checks.privateSheetStrict, 'boolean');
  assert.equal(typeof parsed.checks.telegramConfigured, 'boolean');
  assert.equal(typeof parsed.checks.adminPinRateStore, 'string');
});
