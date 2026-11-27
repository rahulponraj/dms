// POST /api/notify  - called by the HQ app (browser) to message the transporter on WhatsApp.
// Header:  Authorization: Bearer <HQ user's Supabase access token>
// Body:    { "invoice_id": "...", "kind": "assigned" | "pod_rejected" | "pod_approved", "note": "..." }
// "assigned" starts the Zenter workflow (External Trigger).  The other two go to a small Zenter "notify" flow.
// Env (optional until Zenter is connected): ZENTER_TRIGGER_URL, ZENTER_NOTIFY_URL, ZENTER_TRIGGER_TOKEN
const L = require('./_lib');
const J = require('../journey-core.js');

async function callZenter(url, payload) {
  if (!url) return { sent: false, reason: 'Zenter URL not configured yet' };
  const h = { 'Content-Type': 'application/json' }; if (process.env.ZENTER_TRIGGER_TOKEN) h.Authorization = 'Bearer ' + process.env.ZENTER_TRIGGER_TOKEN;
  try { const r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(payload) }); return { sent: r.ok, http: r.status }; }
  catch (e) { return { sent: false, reason: e.message }; }
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured.' });
  const admin = await L.requireAdmin(req); if (!admin) return res.status(401).json({ error: 'HQ sign-in required' });
  const b = L.body(req); if (!b || !b.invoice_id || !b.kind) return res.status(400).json({ error: 'invoice_id and kind are required' });
  try {
    const inv = await L.findInvoice({ invoice_id: b.invoice_id }); if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    if (b.kind === 'assigned' && !inv.transporter_phone) return res.status(422).json({ error: 'The transporter has no WhatsApp number yet. Add it in Masters.' });
    const r = J.applyHQ(inv, b.kind, b); if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
    // Zenter External Trigger format: phone (required), action "start", variables (become {{invoice_no}} etc. in the flow), event_id (makes retries safe)
    const payload = { phone: String(inv.transporter_phone || '').replace(/\D/g, ''), action: 'start', event_id: inv.id + ':' + b.kind + ':' + Date.now(),
      variables: { invoice_no: inv.invoice_no, transporter: inv.transporter_name, dealer: inv.dealer, city: inv.city, units: inv.units, expected_date: inv.expected_date, message: r.messages[0].body, kind: b.kind, note: b.note || '' } };
    const z = await callZenter(b.kind === 'assigned' ? process.env.ZENTER_TRIGGER_URL : process.env.ZENTER_NOTIFY_URL, payload);
    await L.persist(inv, { messages: r.messages, log: [{ actor: admin.name, action: z.sent ? 'WhatsApp sent: ' + r.messages[0].kind : 'WhatsApp queued (Zenter not connected): ' + r.messages[0].kind, note: null }] });
    res.status(200).json({ ok: true, sent: z.sent, zenter: z });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
