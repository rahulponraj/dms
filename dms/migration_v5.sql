-- DMS v5: the DMS sends the WhatsApp status checks itself (Zenter no longer waits and loops).
-- Run once in Supabase > SQL editor. Safe to run again.

-- When the transporter (or HQ for them) last reported on a load. Loads reported on longest ago are asked about first.
alter table invoices add column if not exists wa_checked_at timestamptz;

-- When the next status check goes to this transporter (set by the DMS after every report).
alter table transporters add column if not exists next_check_at timestamptz;

-- Loads already on the road: treat their last update as their last report, and plan a check for their transporters.
update invoices i set wa_checked_at = coalesce((select max(l.created_at) from activity_log l where l.invoice_id = i.id), now())
  where i.wa_checked_at is null and i.status in ('dispatched', 'in_transit');
update transporters t set next_check_at = now() + interval '2 minutes'
  where t.next_check_at is null and exists (select 1 from invoices i where i.transporter_id = t.id and i.status in ('dispatched', 'in_transit'));

-- Every minute, ask the DMS to send the status checks that are due.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule(jobid) from cron.job where jobname = 'dms-status-tick';
select cron.schedule('dms-status-tick', '* * * * *',
  $$ select net.http_post(url := 'https://dms-green-three.vercel.app/api/tick', headers := '{"Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb) $$);

notify pgrst, 'reload schema';
