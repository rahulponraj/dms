# DMS setup
1. Supabase: run `schema.sql` in SQL Editor. Create users under Authentication (1 admin; transporters no longer need logins), then insert their `profiles` rows (see end of schema.sql).
2. Put Project URL + anon key in `config.js`.
3. Log in as admin. Masters > Import transporters.csv, then dealers.csv. Then Invoices > Import CSV with invoices_history.csv (your 732 tracker rows). New invoices: Invoices > Upload invoice PDF.
4. Deploy: push this folder to GitHub, import in Vercel (framework: Other, no build). Done.
5. Demo: on the sign-in screen use "Demo as HQ" for sample data (nothing is saved). It includes a simulated transporter WhatsApp so you can present the whole journey. No database changes are needed for the dashboards.
6. Existing project? Run `migration_v2.sql` once in the SQL Editor (adds GSTIN, articles and PDF columns).
7. ERP endpoint: in Vercel > Settings > Environment Variables add SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (secret, never put it in config.js) and ERP_API_KEY (any long random string), then redeploy. The ERP calls POST /api/invoice with header x-api-key. Sample payload is shown in Masters > ERP integration.
8. **WhatsApp journey (transporters on WhatsApp, HQ in this app):** run `migration_v3.sql`, add each transporter's WhatsApp number in Masters, then follow `ZENTER_SETUP.md` (environment variables and the API Call blocks for the Zenter workflow). The journey itself is described in `JOURNEY.md`; the Zenter flow is drawn in `zenter_workflow_journey.png` and on the app's "WhatsApp journey" page.

Files: `journey-core.js` (journey rules, shared by the API and the demo), `api/journey.js` (Zenter calls this), `api/notify.js` (the app calls this to message the transporter), `api/invoice.js` (ERP calls this).
