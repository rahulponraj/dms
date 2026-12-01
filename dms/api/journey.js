// POST /api/journey  - called by the Zenter workflow's "API Call" blocks (and nothing else).
// Header:  x-api-key: <ZENTER_API_KEY>
// Body:    { "invoice_no": "JL/26-27/6617", "event": "lr", ...fields }   see ZENTER_SETUP.md for each event.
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

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and ZENTER_API_KEY in Vercel.' });
  if (req.headers['x-api-key'] !== L.env().API_KEY) return res.status(401).json({ error: 'Invalid API key' });
  const b = L.body(req); if (!b) return res.status(400).json({ error: 'Body must be JSON' });
  if (!b.invoice_no || !b.event) return res.status(400).json({ error: 'invoice_no and event are required' });
  try {
    const inv = await L.findInvoice({ invoice_no: String(b.invoice_no) });
    if (!inv) return res.status(404).json({ error: 'Invoice not found: ' + b.invoice_no });
    if (b.event === 'pod' && b.media_url && !/^(https?:\/\/|pod\/)/.test(String(b.media_url).trim())) {
      const path = await fetchPodPhoto(b.media_url, inv.invoice_no); if (path) b.media_url = path;
    }
    const r = J.applyEvent(inv, String(b.event), b);
    if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
    await L.persist(inv, r);
    res.status(200).json({ ok: true, invoice_no: inv.invoice_no, event: b.event, status: r.patch.status || inv.status, noop: !!r.noop, pod_url: r.patch.pod_url || undefined });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
