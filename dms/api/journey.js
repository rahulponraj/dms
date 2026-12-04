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

/* Status-check text (the status-check flow's first API call). Asks about the transporter's current load, which the DMS
   set when it sent this check (api/tick); advance=true is the "Other load" button: the next load in the list. */
async function loadAction(t, advance) {
  const loads = await L.invoicesOf(t.id, J.LOOP);
  if (!loads.length) return { ok: true, count: 0, msg: J.NO_LOADS };
  let i = loads.findIndex(x => x.id === t.current_invoice_id);
  if (i < 0) i = loads.indexOf([...loads].sort(L.byCheck)[0]); else if (advance) i = (i + 1) % loads.length;
  const cur = loads[i]; if (cur.id !== t.current_invoice_id) await L.setCurrent(t.id, cur.id);
  return { ok: true, count: loads.length, invoice_no: cur.invoice_no, msg: J.loadMessage(cur, i + 1, loads.length, loads) };
}

/* A form value Zenter filled in, or '' (empty, or a {{placeholder}} Zenter left as it was). */
const given = v => { const s = String(v == null ? '' : v).trim(); return /\{\{/.test(s) ? '' : s; };

/* Which loads the transporter meant. text: "all", "1,3", "1 and 3", "2-4", or invoice numbers / their endings ("0009").
   Numbers up to the list length are positions in the status-check list (same order as loadMessage). Empty: the current load. */
function selectLoads(pool, text, current) {
  const t = String(text || '').trim(); if (!t) return { list: [current], unknown: [] };
  if (/^(all|every|sab|ellam)\b/i.test(t) || /^എല്ലാ/.test(t)) return { list: pool.slice(), unknown: [] };
  const list = [], unknown = [], add = x => { if (x && !list.includes(x)) list.push(x); };
  t.replace(/(\d+)\s*-\s*(\d+)/g, (m, a, b) => { a = +a; b = +b; if (a >= 1 && b <= pool.length && a <= b && b - a < 50) { for (let i = a; i <= b; i++) add(pool[i - 1]); return ' '; } return m; })
    .split(/[\s,;&+]+|\band\b/i).map(x => x.trim()).filter(Boolean).forEach(tok => {
      if (/^\d+$/.test(tok) && +tok >= 1 && +tok <= pool.length) return add(pool[+tok - 1]);
      const m = pool.filter(x => x.invoice_no.toLowerCase() === tok.toLowerCase() || x.invoice_no.toLowerCase().endsWith(tok.toLowerCase()));
      if (m.length === 1) add(m[0]); else unknown.push(tok);
    });
  return { list: list.length ? list : [current], unknown };
}

/* Apply one In transit / Delay / POD answer to several loads. POD photos: photo n goes to load n; with fewer photos
   than loads the first photo is used for the rest (HQ checks it in POD review). */
async function applyToMany(t, event, b, sel) {
  let photos = [];
  if (event === 'pod') {
    for (const ref of [b.media_url, b.media_url2, b.media_url3].map(given).filter(Boolean)) {
      photos.push(/^(https?:\/\/|pod\/)/.test(ref) ? ref : (await fetchPodPhoto(ref, sel.list[photos.length] ? sel.list[photos.length].invoice_no : sel.list[0].invoice_no)) || ref);
    }
  }
  const failed = [], now = new Date().toISOString(); let date = '', last = null;
  // every selected load at once (Zenter waits only a few seconds for this answer)
  const results = await Promise.all(sel.list.map(async (x, i) => {
    const inv = await L.findInvoice({ invoice_id: x.id });
    const d = { ...b }; if (event === 'pod') d.media_url = photos[i] || photos[0] || '';
    const r = J.applyEvent(inv, event, d);
    if (!r.ok) return { inv, error: r.error };
    if (sel.list.length > 1) r.log.forEach(l => { l.note = [l.note, 'one answer for ' + sel.list.length + ' loads'].filter(Boolean).join(' · '); });
    r.patch.wa_checked_at = now;
    await L.persist(inv, r);
    return { inv, r };
  }));
  const done = [];
  for (const { inv, r, error } of results) {
    if (error) { failed.push(inv.invoice_no + ': ' + error); continue; }
    if (r.patch.revised_date) date = r.patch.revised_date;
    last = { invoice_no: inv.invoice_no, status: r.patch.status || inv.status, pod_url: r.patch.pod_url || undefined, noop: !!r.noop };
    done.push(inv);
  }
  const msg = J.doneMessage(event, done.map(x => x.invoice_no), { date, unknown: sel.unknown, failed });
  // the confirmation the transporter gets on WhatsApp, also kept in each load's chat in the DMS
  const [next_check] = await Promise.all([L.planNextCheck(t.id), ...done.map(inv => L.persist(inv, { messages: [{ direction: 'out', kind: 'done', body: msg }] }))]);
  const out = { ok: done.length > 0, event, updated: done.map(x => x.invoice_no), unknown: sel.unknown, failed, next_check, msg };
  if (done.length === 1 && last) Object.assign(out, last);   // one load: same fields as before (invoice_no, status, pod_url)
  if (!done.length) out.error = failed.join('; ') || 'nothing updated';
  return out;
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
      // One answer for several loads: "All in transit", or the load numbers typed in the Delay / POD form.
      if (['in_transit', 'delay', 'pod'].includes(event)) {
        const sel = event === 'in_transit' && /\ball\b/i.test(given(b.choice)) ? 'all' : given(b.loads);
        return res.status(200).json(await applyToMany(t, event, b, selectLoads(pool, sel, pick)));
      }
    }
    if (event === 'pod' && b.media_url && !/^(https?:\/\/|pod\/)/.test(String(b.media_url).trim())) {
      const path = await fetchPodPhoto(b.media_url, inv.invoice_no); if (path) b.media_url = path;
    }
    const d = { ...b }; let helpPool = [];
    if (event === 'help') {   // the alert covers every open load of this transporter, not only the one in the current step
      d.hq_line = J.hqLine(await L.getSettings());
      helpPool = t ? await L.invoicesOf(t.id, J.OPEN) : [inv]; d.loads = J.loadList(helpPool.length ? helpPool : [inv]);
    }
    const r = J.applyEvent(inv, event, d);
    if (!r.ok) return res.status(r.status || 400).json({ ok: false, error: r.error });
    await L.persist(inv, r);
    // A report on a load: remember when, then plan the next status check (the next due load in a minute, else later).
    let next_check = undefined;
    if (['lr', 'in_transit', 'delay', 'pod'].includes(event)) {
      await L.rest(`invoices?id=eq.${inv.id}`, { method: 'PATCH', body: JSON.stringify({ wa_checked_at: new Date().toISOString() }) });
      next_check = await L.planNextCheck(inv.transporter_id);
    }
    // the help request also shows on the transporter's other open loads
    if (event === 'help') {
      const others = helpPool.filter(x => x.id !== inv.id);
      if (others.length) await L.rest('activity_log', { method: 'POST', body: JSON.stringify(others.map(x => ({ invoice_id: x.id, actor: 'WhatsApp · transporter', action: 'Transporter asked HQ for help', note: 'Alert raised on ' + inv.invoice_no + '. Open loads: ' + d.loads }))) });
    }
    // the transporter finished (or refused) a load's first steps: send any load that was queued behind it
    // (api/tick sends it a little later, after Zenter's confirmation for this answer)
    let released = null; if (['lr', 'rejected'].includes(event) && !r.noop) { const at = await L.planRelease(inv.transporter_id); if (at) released = { queued_send_at: at }; }
    const out = { ok: true, invoice_no: inv.invoice_no, event, status: r.patch.status || inv.status, noop: !!r.noop, pod_url: r.patch.pod_url || undefined };
    if (event === 'help') out.msg = r.messages[r.messages.length - 1].body;
    // LR / Reject from the journey flow: a confirmation for WhatsApp, also kept in the DMS chat
    if (['lr', 'rejected'].includes(event) && !r.noop) {
      out.msg = J.doneMessage(event, [inv.invoice_no], { lr: r.patch.lr_no });
      await L.persist(inv, { messages: [{ direction: 'out', kind: 'done', body: out.msg }] });
    }
    if (released) out.released = released;
    if (next_check !== undefined) out.next_check = next_check;
    res.status(200).json(out);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
