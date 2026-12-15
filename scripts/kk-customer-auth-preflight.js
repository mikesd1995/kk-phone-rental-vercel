#!/usr/bin/env node
'use strict';

// Fail-closed preflight checker for Customer Portal Web LINE Login (/portal/).
// Mirrors api/kk-customer-auth.js & server/kk-customer-auth-store.js 1:1.
// Never prints secret values — reports presence & format validation only.

function inspectCustomerAuthEnv(env = process.env) {
  const keys = [
    'KK_CUSTOMER_LOGIN_ENABLED',
    'KK_LINE_LOGIN_PROVIDER_VERIFIED',
    'KK_CUSTOMER_AUTH_MIGRATION_VERIFIED',
    'KK_LINE_LOGIN_CHANNEL_ID',
    'KK_LINE_LOGIN_CHANNEL_SECRET',
    'KK_LINE_LOGIN_PROVIDER_ID',
    'KK_LINE_LOGIN_CALLBACK_URL',
    'KK_CUSTOMER_AUTH_SESSION_SECRET',
    'KK_CUSTOMER_AUTH_SUPABASE_URL',
    'KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY'
  ];

  const missing = [];
  const invalid = [];

  for (const k of keys) {
    if (!env[k] || !String(env[k]).trim()) missing.push(k);
  }

  // Match api/kk-customer-auth.js:30 raw string regex (no trim)
  if (env.KK_LINE_LOGIN_CHANNEL_ID && !/^\d{6,20}$/.test(String(env.KK_LINE_LOGIN_CHANNEL_ID))) {
    invalid.push('KK_LINE_LOGIN_CHANNEL_ID (must be raw 6-20 digits with no whitespace)');
  }
  if (env.KK_CUSTOMER_AUTH_SESSION_SECRET && String(env.KK_CUSTOMER_AUTH_SESSION_SECRET).length < 32) {
    invalid.push('KK_CUSTOMER_AUTH_SESSION_SECRET (must be >=32 chars)');
  }
  // Match api/kk-customer-auth.js:26-29
  if (env.KK_LINE_LOGIN_CALLBACK_URL) {
    try {
      const u = new URL(env.KK_LINE_LOGIN_CALLBACK_URL);
      if (u.protocol !== 'https:' || u.username || u.password || u.hash ||
          u.pathname !== '/api/kk-customer-auth' || u.search !== '?action=callback') {
        invalid.push('KK_LINE_LOGIN_CALLBACK_URL (must be https://<origin>/api/kk-customer-auth?action=callback without credentials or hash)');
      }
    } catch (_) {
      invalid.push('KK_LINE_LOGIN_CALLBACK_URL (invalid URL)');
    }
  }
  // Match server/kk-customer-auth-store.js:10-11
  if (env.KK_CUSTOMER_AUTH_SUPABASE_URL) {
    const cleanUrl = String(env.KK_CUSTOMER_AUTH_SUPABASE_URL).trim().replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cleanUrl)) {
      invalid.push('KK_CUSTOMER_AUTH_SUPABASE_URL (must match https://<ref>.supabase.co)');
    }
  }
  if (env.KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY && String(env.KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY).trim().length < 20) {
    invalid.push('KK_CUSTOMER_AUTH_SUPABASE_SERVICE_ROLE_KEY (must be >=20 chars)');
  }

  const ready = missing.length === 0 &&
    invalid.length === 0 &&
    env.KK_CUSTOMER_LOGIN_ENABLED === 'true' &&
    env.KK_LINE_LOGIN_PROVIDER_VERIFIED === 'true' &&
    env.KK_CUSTOMER_AUTH_MIGRATION_VERIFIED === 'true';

  return {
    ready,
    enabled_flag: env.KK_CUSTOMER_LOGIN_ENABLED === 'true',
    provider_verified: env.KK_LINE_LOGIN_PROVIDER_VERIFIED === 'true',
    migration_verified: env.KK_CUSTOMER_AUTH_MIGRATION_VERIFIED === 'true',
    missing,
    invalid
  };
}

if (require.main === module) {
  const report = inspectCustomerAuthEnv(process.env);
  console.log(JSON.stringify(report, null, 2));
  if (!report.ready) process.exitCode = 1;
}

module.exports = { inspectCustomerAuthEnv };
