import { handleSchedule } from '@vercel/schedules';
import DailyDigest from '../server/line-daily-owner-digest.js';

export const POST = handleSchedule(async (metadata) => {
  const result = await DailyDigest.sendDailyOwnerDigest({
    mode: 'today',
    forceSend: false,
    executionId: metadata.executionId,
  });

  console.info('KK_DAILY_OWNER_DIGEST', JSON.stringify({
    name: metadata.name,
    execution_id: metadata.executionId,
    scheduled_at: metadata.scheduledAt.toISOString(),
    sent: result.sent === true,
    skipped: result.skipped === true,
    reason: result.reason || null,
    today_count: result.today_count || 0,
    tomorrow_count: result.tomorrow_count || 0,
  }));
});
