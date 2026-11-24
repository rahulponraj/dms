// POST /api/invoice  — receives new invoices from the ERP.
// Vercel env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ERP_API_KEY
const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const { SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: KEY, ERP_API_KEY } = process.env;
  if (!URL_ || !KEY || !ERP_API_KEY) return res.status(500).json({ error: 'Server is not configured. Set the Vercel environment variables.' });
  if (req.headers['x-api-key'] !== ERP_API_KEY) return res.status(401).json({ error: 'Invalid API key' });
  let body = req.body; if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return res.status(400).json({ error: 'Body must be JSON' }); } }
  const list = Array.isArray(body) ? body : Array.isArray(body?.invoices) ? body.invoices : body ? [body] : [];
  if (!list.length) return res.status(400).json({ error: 'No invoices in request' });
  const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' };
  const q = (path, opt = {}) => fetch(`${URL_}/rest/v1/${path}`, { ...opt, headers: { ...H, ...(opt.headers || {}) } });
  const dealers = await (await q('dealers?select=id,code,name,gstin,transit_days,default_transporter_id')).json();
  if (!Array.isArray(dealers)) return res.status(500).json({ error: 'Could not read dealers', detail: dealers });
  const results = [];
  for (const x of list) {
    const no = x.invoice_no;
    try {
      if (!no || !/^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date || '')) throw new Error('invoice_no and invoice_date (YYYY-MM-DD) are required');
      let d = dealers.find(v => (x.dealer_code && v.code === x.dealer_code) || (x.dealer_gstin && v.gstin === x.dealer_gstin) || (x.dealer_name && norm(v.name) === norm(x.dealer_name)));
      if (!d) {
        if (!x.dealer_name) throw new Error('Dealer not found. Send dealer_code, dealer_gstin or dealer_name');
        const r = await q('dealers', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ code: 'E' + Date.now().toString(36).toUpperCase(), name: x.dealer_name, gstin: x.dealer_gstin || null, city: x.dealer_city || null, state: x.dealer_state || null, transit_days: 3 }) });
        const j = await r.json(); if (!r.ok) throw new Error('Could not create dealer: ' + (j.message || r.status)); d = j[0]; dealers.push(d);
      }
      const e = new Date(x.invoice_date + 'T00:00:00Z'); e.setUTCDate(e.getUTCDate() + (d.transit_days || 3));
      const row = { invoice_no: no, invoice_date: x.invoice_date, amount: x.amount ?? null, units: x.units ?? null, dealer_id: d.id, expected_date: e.toISOString().slice(0, 10), suggested_transporter_id: d.default_transporter_id, status: 'imported', items: x.items || null, delivery_no: x.delivery_no || null, source: 'erp' };
      const r = await q('invoices?on_conflict=invoice_no', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify(row) });
      const j = await r.json(); if (!r.ok) throw new Error(j.message || 'Save failed');
      if (!j.length) { results.push({ invoice_no: no, status: 'duplicate' }); continue; }
      await q('activity_log', { method: 'POST', body: JSON.stringify({ invoice_id: j[0].id, actor: 'ERP', action: 'Invoice received from ERP' }) });
      results.push({ invoice_no: no, status: 'created', id: j[0].id });
    } catch (err) { results.push({ invoice_no: no || null, status: 'error', message: err.message }); }
  }
  res.status(200).json({ results });
};
