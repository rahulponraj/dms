// POST /api/journey  - called by the Zenter workflow's "API Call" blocks (and nothing else).
// Header:  x-api-key: <ZENTER_API_KEY>
// Body:    { "invoice_no": "JL/26-27/6617", "event": "lr", ...fields }          - one specific invoice
//     or:  { "phone": "9198xxxxxxxx", "event": "in_transit", ...fields }         - the load this transporter is updating now
//     or:  { "phone": "...", "event": "load", "advance": true|false }            - status-check text for the current / next load
// One WhatsApp conversation per transporter: the DMS remembers which load they are updating (transporters.current_invoice_id).
const L = require('./_lib');
const J = require('../journey-core.js');

/* The POD form gives a WhatsApp media reference, not a link. Fetch the photo from Zenter (getMedia, our org key)
   and store it in the private 'docs' bucket; the invoice then keeps the storage path like any uploaded POD. */
async function fetchPodPhoto(ref, invoiceNo) {
  const k = process.env.ZENTER_ORG_API_KEY, { URL: U, KEY } = L.env(); if (!k) return null;
  try {
    const r = await fetch(process.env.ZENTER_MEDIA_URL || 'https://api.zenter.ai/api/external-triggers/getMedia', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': k }, body: JSON.stringify({ media: ref }) });
    if (!r.ok) { console.log('getMedia failed', r.status); return null; }
    const type = (r.headers.get('content-type') || 'image/jpeg').split(';')[0], buf = Buffer.from(await r.arrayBuffer()); if (!buf.length) return null;
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[type] || 'jpg';
    const path = 'pod/' + String(invoiceNo).replace(/[^\w-]/g, '-') + '-' + Date.now() + '-whatsapp.' + ext;
    const u = await fetch(U + '/storage/v1/object/docs/' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + KEY, apikey: KEY, 'Content-Type': type }, body: buf });
    if (!u.ok) { console.log('POD storage upload failed', u.status, (await u.text()).slice(0, 200)); return null; }
    return path;
  } catch (e) { console.log('getMedia error', e.message); return null; }
}

/* Status-check text for the transporter's current load (advance=true moves to the next one: the "Other load" button). */
async function loadAction(t, advance) {
  const loads = await L.invoicesOf(t.id, J.LOOP);
  if (!loads.length) {
    await L.stopJourney(t.whatsapp_no || t.phone);   // nothing left to check: end this transporter's run
    return { ok: true, count: 0, msg: 'You have no open loads right now. Thank you!' };
  }
  let i = loads.findIndex(x => x.id === t.current_invoice_id); if (i < 0) i = 0; else if (advance) i = (i + 1) % loads.length;
  const cur = loads[i]; if (cur.id !== t.current_invoice_id) await L.setCurrent(t.id, cur.id);
  return { ok: true, count: loads.length, invoice_no: cur.invoice_no, msg: J.loadMessage(cur, i + 1, loads.length) };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and ZENTER_API_KEY in Vercel.' });
  if (req.headers['x-api-key'] !== L.env().API_KEY) return res.status(401).json({ error: 'Invalid API key' });
  const b = L.body(req); if (!b) return res.status(400).json({ error: 'Body must be JSON' });
  const event = String(b.event || ''), byInvoice = b.invoice_no && !/\{\{/.test(String(b.invoice_no));
  if (!event || (!byInvoice && !b.phone)) return res.status(400).json({ error: 'event and invoice_no (or phone) are required' });
  try {
    let inv, t;
    if (byInvoice) {
      inv = await L.findInvoice({ invoice_no: String(b.invoice_no) });
      if (!inv) return res.status(404).json({ error: 'Invoice not found: ' + b.invoice_no });
    } else {
      t = await L.transporterByPhone(b.phone);
      if (!t) return res.status(404).json({ error: 'No transporter with WhatsApp number ' + b.phone });
      if (event === 'load') return res.status(200).json(await loadAction(t, b.advance === true || b.advance === 'true'));
      // the load this transporter is updating now; "help" may also be about a load still waiting for Accept / LR
      const pool = await L.invoicesOf(t.id, event === 'help' ? J.OPEN : J.LOOP);
      const pick = pool.find(x => x.id === t.current_invoice_id) || pool[0];
      if (!pick) return res.status(409).json({ ok: false, error: 'This transporter has no open load to update.' });
      inv = await L.findInvoice({ invoice_id: pick.id });
    }
    if (event === 'pod' && b.media_url && !/^(https?:\/\/|pod\/)/.test(String(b.media_url).trim())) {
      const path = await fetchPodPhoto(b.media_url, inv.invoice_no); if (path) b.media_url = path;
    }
    const d = { ...b }; if (event === 'help') d.hq_line = J.hqLine(await L.getSettings());
    const r = J.applyEvent(inv, event, d);
    if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
    await L.persist(inv, r);
    // after the LR the load joins the status loop: make it the one the next status check asks about
    if (event === 'lr' && !r.noop && inv.transporter_id) await L.setCurrent(inv.transporter_id, inv.id);
    // the transporter finished (or refused) a load's first steps: send any load that was queued behind it
    let released = null; if (['lr', 'rejected'].includes(event) && !r.noop) released = await L.releaseQueue(inv.transporter_id);
    const out = { ok: true, invoice_no: inv.invoice_no, event, status: r.patch.status || inv.status, noop: !!r.noop, pod_url: r.patch.pod_url || undefined };
    if (event === 'help') out.msg = r.messages[r.messages.length - 1].body;
    if (released) out.released = released;
    res.status(200).json(out);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
