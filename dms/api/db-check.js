// POST /api/db-check  - read-only: lists the columns the database really has, so schema problems are easy to spot.
// Header: x-api-key: <ZENTER_API_KEY>
const L = require('./_lib');
const WANT = {
  invoices: ['id', 'invoice_no', 'invoice_date', 'amount', 'units', 'items', 'source', 'invoice_pdf', 'delivery_no', 'dispatch_date', 'delivery_date', 'dealer_id', 'expected_date', 'transporter_id', 'suggested_transporter_id', 'status', 'discrepancy', 'lr_no', 'lr_url', 'delay_reason', 'revised_date', 'pod_url', 'pod_status', 'pod_note', 'reject_reason', 'excel_url', 'escalated', 'escalation_note', 'created_at'],
  dealers: ['id', 'code', 'name', 'city', 'state', 'gstin', 'transit_days', 'default_transporter_id'],
  transporters: ['id', 'name', 'contact', 'phone', 'email', 'whatsapp_no'],
  messages: ['id', 'invoice_id', 'direction', 'kind', 'body', 'media_url', 'created_at'],
  activity_log: ['id', 'invoice_id', 'actor', 'action', 'note', 'created_at'],
};
module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured.' });
  if (req.headers['x-api-key'] !== L.env().API_KEY) return res.status(401).json({ error: 'Invalid API key' });
  try {
    const { URL: U, KEY } = L.env();
    const spec = await (await fetch(`${U}/rest/v1/`, { headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, Accept: 'application/openapi+json' } })).json();
    const defs = spec.definitions || (spec.components && spec.components.schemas) || {}, out = {};
    for (const [t, want] of Object.entries(WANT)) {
      const have = defs[t] ? Object.keys(defs[t].properties || {}) : null;
      out[t] = have ? { missing: want.filter(c => !have.includes(c)), extra: have.filter(c => !want.includes(c)) } : { table_missing: true };
    }
    res.status(200).json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
};
