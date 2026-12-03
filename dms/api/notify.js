// POST /api/notify  - called by the HQ app (browser) to message the transporter on WhatsApp.
// Header:  Authorization: Bearer <HQ user's Supabase access token>
// Body:    { "invoice_id": "...", "kind": "assigned" | "pod_rejected" | "pod_approved", "note": "..." }
// "assigned" starts the Zenter workflow (External Trigger).  The other two go to a small Zenter "notify" flow.
// Env (optional until Zenter is connected): ZENTER_TRIGGER_URL, ZENTER_NOTIFY_URL, ZENTER_TRIGGER_TOKEN
const L = require('./_lib');
const J = require('../journey-core.js');

async function callZenter(url, payload) {
  if (!url) return { sent: false, reason: 'Zenter URL not configured yet' };
  // Zenter authenticates external triggers with the organisation API key in the x-api-key header.
  const h = { 'Content-Type': 'application/json' }; const k = process.env.ZENTER_ORG_API_KEY || process.env.ZENTER_TRIGGER_TOKEN; if (k) h['x-api-key'] = k;
  try { const r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify(payload) }); let detail = ''; if (!r.ok) detail = String(await r.text()).slice(0, 200); return { sent: r.ok, http: r.status, detail }; }
  catch (e) { return { sent: false, reason: e.message }; }
}

/* Send one approved WhatsApp TEMPLATE through Zenter's "Send WhatsApp Message" API (multipart: body JSON + optional file).
   Templates are the only thing WhatsApp lets a business send outside the 24-hour window. Template names come from env. */
async function sendTemplate(name, phone, userName, variables) {
  const k = process.env.ZENTER_ORG_API_KEY; if (!name) return { sent: false, reason: 'No approved template name set for this message yet' }; if (!k) return { sent: false, reason: 'ZENTER_ORG_API_KEY not set' };
  try {
    const fd = new FormData(); fd.append('body', JSON.stringify({ template_name: name, user_phone: phone, user_name: userName || undefined, variables }));
    const r = await fetch(process.env.ZENTER_SEND_URL || 'https://api.zenter.ai/api/ext/sendWhatsAppMessage', { method: 'POST', headers: { 'x-api-key': k }, body: fd });
    const t = await r.text(); return { sent: r.ok, http: r.status, detail: r.ok ? '' : t.slice(0, 200) };
  } catch (e) { return { sent: false, reason: e.message }; }
}

module.exports = async (req, res) => {
  if (L.cors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured.' });
  const admin = await L.requireAdmin(req); if (!admin) return res.status(401).json({ error: 'HQ sign-in required' + (req.__authWhy ? ' (' + req.__authWhy + ')' : '') });
  const b = L.body(req); if (!b || !b.invoice_id || !b.kind) return res.status(400).json({ error: 'invoice_id and kind are required' });
  try {
    const inv = await L.findInvoice({ invoice_id: b.invoice_id }); if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    if (['assigned', 'send_now'].includes(b.kind) && !inv.transporter_phone) return res.status(422).json({ error: 'The transporter has no WhatsApp number yet. Add it in Masters.' });
    const kind = b.kind === 'send_now' ? 'assigned' : b.kind;
    const r = J.applyHQ(inv, kind, b); if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
    const phone = String(inv.transporter_phone || '').replace(/\D/g, '');
    if (kind === 'assigned') {
      // One conversation per transporter: if they are still accepting / entering LR for another load, queue this one.
      const busy = b.kind === 'send_now' ? [] : await L.busyWith(inv.transporter_id, inv.id);
      if (busy.length) {
        await L.rest(`invoices?id=eq.${inv.id}`, { method: 'PATCH', body: JSON.stringify({ wa_queued: true }) });
        await L.persist(inv, { log: [{ actor: admin.name, action: 'WhatsApp queued: T1', note: 'Sent automatically after ' + busy.map(x => x.invoice_no).join(', ') + ' is accepted with LR or rejected' }] });
        return res.status(200).json({ ok: true, sent: false, queued: true, waiting_for: busy.map(x => x.invoice_no) });
      }
      const z = await L.startJourney(inv, 'assigned', r.messages[0].body);
      if (inv.wa_queued) await L.rest(`invoices?id=eq.${inv.id}`, { method: 'PATCH', body: JSON.stringify({ wa_queued: false }) });
      await L.persist(inv, { messages: r.messages, log: [{ actor: admin.name, action: (z.sent ? 'WhatsApp sent: ' : 'WhatsApp not sent: ') + 'T1', note: z.sent ? null : String(z.reason || z.detail || 'unknown').slice(0, 160) }] });
      return res.status(200).json({ ok: true, sent: z.sent, zenter: z });
    }
    // Zenter External Trigger format: phone (required), action "start", variables (become {{invoice_no}} etc. in the flow), event_id (makes retries safe)
    const payload = { flow_key: process.env.ZENTER_FLOW_KEY || 'dms_transporter_journey', phone, action: 'start', name: inv.transporter_name || undefined, event_id: inv.id + ':' + b.kind + ':' + Date.now(),
      variables: { invoice_no: inv.invoice_no, transporter: inv.transporter_name, dealer: inv.dealer, city: inv.city, units: inv.units, expected_date: inv.expected_date, message: r.messages[0].body, kind: b.kind, note: b.note || '', phone } };
    // HQ follow-ups run as small Zenter flows (they can wait for the transporter's reply); an approved template is the fallback
    const FLOW = { pod_rejected: process.env.ZENTER_FLOW_RESEND || 'dms_pod_resend', pod_approved: process.env.ZENTER_FLOW_CLOSED || 'dms_closed_notice' };
    const tplName = b.kind === 'pod_rejected' ? process.env.ZENTER_TPL_POD_REJECTED : b.kind === 'pod_approved' ? process.env.ZENTER_TPL_CLOSED : '';
    let z;
    if (tplName) z = await sendTemplate(tplName, phone, inv.transporter_name, b.kind === 'pod_rejected' ? [inv.invoice_no, b.note || 'please check the stamp is visible'] : [inv.invoice_no]);
    else z = await callZenter(process.env.ZENTER_TRIGGER_URL, { ...payload, flow_key: FLOW[b.kind] });
    await L.persist(inv, { messages: r.messages, log: [{ actor: admin.name, action: (z.sent ? 'WhatsApp sent: ' : 'WhatsApp not sent: ') + r.messages[0].kind, note: z.sent ? null : String(z.reason || z.detail || 'unknown').slice(0, 160) }] });
    res.status(200).json({ ok: true, sent: z.sent, zenter: z });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
