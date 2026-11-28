// POST /api/journey  - called by the Zenter workflow's "API Call" blocks (and nothing else).
// Header:  x-api-key: <ZENTER_API_KEY>
// Body:    { "invoice_no": "JL/26-27/6617", "event": "lr", ...fields }   see ZENTER_SETUP.md for each event.
const L = require('./_lib');
const J = require('../journey-core.js');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and ZENTER_API_KEY in Vercel.' });
  if (req.headers['x-api-key'] !== L.env().API_KEY) return res.status(401).json({ error: 'Invalid API key' });
  const b = L.body(req); if (!b) return res.status(400).json({ error: 'Body must be JSON' });
  console.log('journey body', JSON.stringify(b).slice(0, 600));   // lets us see exactly what Zenter sends
  if (!b.invoice_no || !b.event) return res.status(400).json({ error: 'invoice_no and event are required' });
  try {
    const inv = await L.findInvoice({ invoice_no: String(b.invoice_no) });
    if (!inv) return res.status(404).json({ error: 'Invoice not found: ' + b.invoice_no });
    const r = J.applyEvent(inv, String(b.event), b);
    if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
    await L.persist(inv, r);
    res.status(200).json({ ok: true, invoice_no: inv.invoice_no, event: b.event, status: r.patch.status || inv.status, noop: !!r.noop });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
