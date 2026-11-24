-- Run once in Supabase > SQL Editor (existing projects)
alter table dealers add column if not exists gstin text;
create index if not exists dealers_gstin_idx on dealers(gstin);
alter table invoices add column if not exists items jsonb;
alter table invoices add column if not exists source text default 'csv';
alter table invoices add column if not exists invoice_pdf text;
alter table invoices add column if not exists delivery_no text;
