-- DMS v4: one WhatsApp conversation per transporter (several open invoices), HQ contact settings, HQ manual updates.
-- Run once in Supabase > SQL editor. Safe to run again.

-- Which invoice the transporter is currently updating on WhatsApp (the "Other load" button moves it).
alter table transporters add column if not exists current_invoice_id uuid references invoices(id) on delete set null;

-- A new load waits here while the same transporter is still accepting / entering LR for another load.
alter table invoices add column if not exists wa_queued boolean not null default false;

-- HQ settings (emergency contact etc.), editable on the dashboard, read by the WhatsApp journey.
create table if not exists app_settings(key text primary key, value text, updated_at timestamptz default now());
alter table app_settings enable row level security;
drop policy if exists "s_read" on app_settings;
create policy "s_read" on app_settings for select to authenticated using(true);
drop policy if exists "s_admin" on app_settings;
create policy "s_admin" on app_settings for all to authenticated using(is_admin()) with check(is_admin());
grant select, insert, update, delete on app_settings to authenticated;
grant all on app_settings to service_role;

insert into app_settings(key, value) values
  ('hq_phone', ''), ('hq_phone_alt', ''), ('hq_hours', '9am to 7pm, Monday to Saturday'), ('hq_note', 'Call HQ for breakdowns, accidents or any problem with a load.')
on conflict (key) do nothing;

notify pgrst, 'reload schema';
