// ligature-reminders: a small Worker that runs every minute and sends reminders that have come
// due as push notifications. It shares the Pages app’s D1 database. Deployed by
// .github/workflows/reminders-worker.yml.
import type { Env } from '../../lib/types';
import { sendDueReminders } from '../../lib/reminder-push';

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      sendDueReminders(env).then((r) => {
        if (r.sent || r.failed || r.error) console.log(JSON.stringify(r));
      }),
    );
  },
} satisfies ExportedHandler<Env>;
