-- Run once in Supabase > SQL Editor (after schema.sql and migration_v2.sql).
-- Adds what the WhatsApp transporter journey needs. Safe to re-run.

-- 1. Transporter WhatsApp number (format: country code + number, no spaces, e.g. 919876543210)
alter table transporters add column if not exists whatsapp_no text;

-- 2. New invoice status 'rejected' (transporter pressed Reject on WhatsApp) + journey fields
alter table invoices drop constraint if exists invoices_status_check;
alter table invoices add constraint invoices_status_check
  check (status in ('imported','assigned','accepted','rejected','dispatched','in_transit','delivered','closed'));
alter table invoices add column if not exists reject_reason text;
alter table invoices add column if not exists excel_url text;
alter table invoices add column if not exists escalated boolean not null default false;
alter table invoices add column if not exists escalation_note text;

-- 3. WhatsApp conversation log (every message in/out, shown as a chat on the invoice)
create table if not exists messages(
  id bigserial primary key,
  invoice_id uuid references invoices(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  kind text,                -- T1..T8 for template messages, 'reply' for transporter replies
  body text,
  media_url text,
  created_at timestamptz default now());
create index if not exists messages_invoice_idx on messages(invoice_id, created_at);

alter table messages enable row level security;
drop policy if exists "m_admin" on messages;
create policy "m_admin" on messages for all to authenticated using(is_admin()) with check(is_admin());
-- Transporters do not use the app any more, so they get no direct access.
-- The API (api/journey.js, api/notify.js) writes with the service role key, which bypasses RLS.

grant select, insert, update, delete on messages to authenticated;
grant usage, select on all sequences in schema public to authenticated;
