// POST /api/tick  - called every minute by Supabase (pg_cron + pg_net, see migration_v5.sql). Sends the status checks
// that are due. Safe to call any time: it only sends checks whose transporters.next_check_at has passed, and claims each
// one before sending, so two ticks at once never send the same check twice.
const L = require('./_lib');

module.exports = async (req, res) => {
  if (!['POST', 'GET'].includes(req.method)) return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured.' });
  try {
    const now = new Date().toISOString();
    const due = await L.json(await L.rest(`transporters?next_check_at=lte.${encodeURIComponent(now)}&select=id,name,whatsapp_no,phone,current_invoice_id,next_check_at`));
    const out = [];
    for (const t of Array.isArray(due) ? due : []) {
      // claim: only the tick that moves next_check_at on from the value it read may send this check
      const claim = await L.json(await L.rest(`transporters?id=eq.${t.id}&next_check_at=eq.${encodeURIComponent(t.next_check_at)}`,
        { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ next_check_at: new Date(Date.now() + 5 * 60000).toISOString() }) }));
      if (!Array.isArray(claim) || !claim.length) continue;
      // still accepting / entering LR for a load on WhatsApp: don't interrupt, try again in 5 minutes (already set by the claim)
      if ((await L.busyWith(t.id)).length) { out.push({ transporter: t.name, skipped: 'busy with Accept / LR' }); continue; }
      // a new load waiting behind the last one goes first (its Accept / LR comes before any status check)
      const rel = await L.releaseQueue(t.id); if (rel) { out.push({ transporter: t.name, released: rel }); continue; }
      out.push({ transporter: t.name, ...(await L.sendStatusCheck(t)) });
    }
    res.status(200).json({ ok: true, checked: out });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
};
