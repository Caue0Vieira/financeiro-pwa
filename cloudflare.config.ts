import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'financeiro-pwa',
    compatibilityDate: '2026-11-17',
    // Server code answers /api/* (Pluggy) and the manifest (icon choice). The rest is static.
    entrypoint,
    workersDev: true,
    previewUrls: false,
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*', '/manifest.webmanifest'] },
    // Hourly: even hours (São Paulo) are the Pluggy webhook backup (imports the connection synced
    // longest ago, then runs Workers AI); odd hours send the push notices. They take turns because
    // of the free plan's subrequest limit per invocation (src/worker/index.ts → scheduledWork).
    triggers: [triggers.scheduled({ schedule: '0 * * * *' })],
    // Logs of each invocation (cron included) in the Cloudflare dashboard; the market refresh also keeps its last outcome in market_refresh_log.
    observability: { enabled: true, redactQueryString: true }, // keeps ?t= of the Passport webhook URL out of the logs
    // Values are set in Cloudflare, never committed: see README → "Open Finance (Pluggy)".
    env: {
      SUPABASE_URL: bindings.secret(),
      SUPABASE_SERVICE_ROLE_KEY: bindings.secret(),
      // The server's own Pluggy app (PLUGGY_CLIENT_ID, _SECRET, PLUGGY_WEBHOOK_SECRET) was retired:
      // each user registers theirs. The code still reads them as optional (src/worker/index.ts → Env).
      // Seals each user's own Pluggy client secret: see README → "Uma aplicação da Pluggy por usuário".
      PLUGGY_CREDENTIALS_KEY: bindings.secret(),
      // Web Push (VAPID): see README → "Notificações push".
      VAPID_PUBLIC_KEY: bindings.secret(),
      VAPID_PRIVATE_KEY: bindings.secret(),
      // Workers AI: categorises what no learned rule covers (src/worker/categorize.ts).
      AI: bindings.ai(),
      BRAPI_TOKEN: bindings.secret(),
      // Who may invite people: see README → "Contas e convites".
      ADMIN_EMAILS: bindings.secret(),
    },
  },
});
