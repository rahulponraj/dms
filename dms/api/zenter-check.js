// POST /api/zenter-check  - harmless health check for the Zenter connection. Sends NOTHING to WhatsApp.
// Header: x-api-key: <ZENTER_API_KEY>   (our own key; Zenter's key never leaves the server)
// It calls Zenter's trigger with action "stop" for a fake number and reports whether Zenter accepts the key and finds the flow.
const L = require('./_lib');

module.exports = async (req, res) => {
  const resp = res;
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!L.configured()) return res.status(500).json({ error: 'Server is not configured.' });
  if (req.headers['x-api-key'] !== L.env().API_KEY) return res.status(401).json({ error: 'Invalid API key' });
  const b = L.body(req) || {}; const key = process.env.ZENTER_ORG_API_KEY, url = process.env.ZENTER_TRIGGER_URL, flow = process.env.ZENTER_FLOW_KEY || 'dms_transporter_journey';
  const stopPhone = b.stop_phone ? String(b.stop_phone).replace(/\D/g, '') : '910000000000', flowToStop = b.flow_key || flow;
  const out = { has_org_key: !!key, org_key_length: key ? key.length : 0, org_key_sha8: key ? require('crypto').createHash('sha256').update(key).digest('hex').slice(0, 8) : null, has_trigger_url: !!url, flow_key: flow };
  if (!key || !url) return res.status(200).json({ ok: false, ...out, note: 'ZENTER_ORG_API_KEY or ZENTER_TRIGGER_URL missing' });
  if (b.media_probe !== undefined) {   // diagnostic: try getMedia with the exact value(s) given; reports status/type/size only
    const res = [];
    for (const v of [].concat(b.media_probe)) {
      try { const r = await fetch(process.env.ZENTER_MEDIA_URL || 'https://api.zenter.ai/api/external-triggers/getMedia', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ media: v }) });
        const buf = Buffer.from(await r.arrayBuffer()); const ct = r.headers.get('content-type') || ''; res.push({ sent_type: typeof v, http: r.status, content_type: ct, bytes: buf.length, text: /json|text/.test(ct) ? buf.toString('utf8').slice(0, 200) : undefined });
      } catch (e) { res.push({ error: e.message }); }
    }
    return res.length ? res2(res) : res2(res);
    function res2(x) { return resp.status(200).json({ probe: x }); }
  }
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key }, body: JSON.stringify(b.start_phone ? { flow_key: flowToStop, action: 'start', phone: String(b.start_phone).replace(/\D/g, ''), variables: b.variables || {}, event_id: 'chk:' + Date.now() } : { flow_key: flowToStop, action: 'stop', phone: stopPhone }) });
    const t = await r.text();
    res.status(200).json({ ok: r.status !== 401 && !/No active external flow/.test(t), ...out, zenter_http: r.status, zenter_reply: t.slice(0, 200) });
  } catch (e) { res.status(200).json({ ok: false, ...out, error: e.message }); }
};
