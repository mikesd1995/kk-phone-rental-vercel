'use strict';

const DEFAULT_SITE_ORIGIN = 'https://kk-phone-rental.vercel.app';

// Public DNS names only. Never infer an origin from an incoming request.
// Reject credentials, alternate ports, paths, trailing dots and wildcard hosts.
function dnsHost(value) {
  if (typeof value !== 'string' || value.length > 253 || !/^[a-z0-9.-]+$/i.test(value)) return '';
  const labels = value.toLowerCase().split('.');
  if (labels.length < 2 || !/^[a-z]/.test(labels.at(-1)) ||
      labels.some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return '';
  return labels.join('.');
}

function getSiteOrigin(env = process.env) {
  const configured = String(env.KK_SITE_ORIGIN || '').trim();
  if (!configured) return DEFAULT_SITE_ORIGIN;
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?\/*$/i.exec(configured);
  const host = match && dnsHost(match[1]);
  if (!host) throw new Error('KK_SITE_ORIGIN_INVALID');
  return 'https://' + host;
}

function getSiteHost(env = process.env) {
  return getSiteOrigin(env).slice('https://'.length);
}

function isAllowedSiteHost(host, env = process.env) {
  const candidate = dnsHost(host);
  if (!candidate) return false;
  return candidate === getSiteHost(env) || String(env.KK_EXTRA_ALLOWED_HOSTS || '')
    .split(',').some(entry => dnsHost(entry.trim()) === candidate);
}

module.exports = { getSiteOrigin, getSiteHost, isAllowedSiteHost };
