module.exports = function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ ok: false, error: 'Method Not Allowed' });
  }
  const env = process.env || {};
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    ok: true,
    service: 'kk-phone-rental',
    timestamp: new Date().toISOString(),
    node: process.version,
    checks: {
      supabaseConfigured: Boolean(
        (env.KK_INBOX_SUPABASE_URL || env.SUPABASE_URL) &&
        (env.KK_INBOX_SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY)
      ),
      privateSheetReaderConfigured: Boolean(env.KK_CORE_PRIVATE_TRANSPORT && env.GOOGLE_SHEET_ID),
      adminScriptConfigured: Boolean(env.KK_ADMIN_SCRIPT_URL && env.KK_ADMIN_API_KEY),
      telegramConfigured: Boolean(env.KK_TELEGRAM_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN)
    }
  });
};
