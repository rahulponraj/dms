// POST /api/hq-update  - HQ records a transporter step on their behalf (lost phone, deleted chat, POD sent by email ...).
// Header:  Authorization: Bearer <HQ user's Supabase access token>
// Body:    { "invoice_id": "...", "event": "accepted|lr|in_transit|delay|pod", "source": "Phone call", ...fields }
//          fields as for /api/journey: lr_no, reason, revised_date (YYYY-MM-DD), media_url (storage path of the uploaded file)
// Runs the same journey rules as WhatsApp, so the invoice moves exactly as if the transporter had answered.
const L = require('./_lib');
const J = require('../journey-core.js');
const ALLOWED = ['accepted', 'lr', 'in_transit', 'delay', 'pod'];

module.exports = async (req, res) => {
  if (L.cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured.' });
  const admin = await L.requireAdmin(req); if (!admin) return res.status(401).json({ error: 'HQ sign-in required' + (req.__authWhy ? ' (' + req.__authWhy + ')' : '') });
  const b = L.body(req); if (!b || !b.invoice_id || !ALLOWED.includes(b.event)) return res.status(400).json({ error: 'invoice_id and event (' + ALLOWED.join(', ') + ') are required' });
  try {
    const inv = await L.findInvoice({ invoice_id: b.invoice_id }); if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    const source = String(b.source || 'HQ').slice(0, 60);
    const r = J.applyEvent(inv, b.event, b, admin.name + ' for transporter (' + source + ')');
    if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
    if (r.noop) return res.status(200).json({ ok: true, noop: true, status: inv.status });
    if (b.event === 'pod' && b.media_url) Object.assign(r.patch, { pod_url: b.media_url, pod_note: null });
    if (inv.wa_queued && ['accepted', 'lr'].includes(b.event)) r.patch.wa_queued = false;   // HQ handled it by phone: no need to send the queued WhatsApp
    r.messages = [];   // nothing was said on WhatsApp: keep the chat history truthful
    if (['lr', 'in_transit', 'delay', 'pod'].includes(b.event)) r.patch.wa_checked_at = new Date().toISOString();   // counts as a report: no status check needed for it now
    await L.persist(inv, r);
    if (r.patch.wa_checked_at) await L.planNextCheck(inv.transporter_id);
    let released = null; if (b.event === 'lr') released = await L.releaseQueue(inv.transporter_id);
    res.status(200).json({ ok: true, status: r.patch.status || inv.status, released });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
