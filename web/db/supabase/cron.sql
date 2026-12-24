-- ALTERNATIVE to the default GitHub Actions schedule (.github/workflows/pump.yml, ADR 0010).
-- Only for running Relaybox on Supabase. Supabase Cron for Relaybox: calls the delivery pump every minute.
-- Run once in the Supabase SQL editor AFTER the app is deployed. Replace the two placeholders:
--   <APP_URL>      your deployed origin, e.g. https://relaybox.vercel.app
--   <CRON_SECRET>  the same value as RELAYBOX_CRON_SECRET in Vercel
-- Requires the pg_cron and pg_net extensions (Database > Extensions). The secret is kept in
-- Supabase Vault. Note: pg_net keeps pending requests (headers included) in net.http_request_queue
-- for a short time, readable by database login roles; use a secret dedicated to this job.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('<CRON_SECRET>', 'relaybox_cron_secret', 'Bearer secret for POST /api/internal/pump');

select cron.schedule(
  'relaybox-pump',
  '* * * * *',
  $$
  select net.http_post(
    url := '<APP_URL>/api/internal/pump',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'relaybox_cron_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- To rotate the secret: select vault.update_secret((select id from vault.secrets where name = 'relaybox_cron_secret'), '<NEW_SECRET>');
-- To stop:             select cron.unschedule('relaybox-pump');
-- To inspect runs:     select * from cron.job_run_details order by start_time desc limit 20;
