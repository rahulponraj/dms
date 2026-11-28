// Shared helpers for the journey API. Files starting with "_" are not exposed as routes by Vercel.
// Env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ZENTER_API_KEY (falls back to ERP_API_KEY)
const env = () => ({ URL: process.env.SUPABASE_URL, KEY: process.env.SUPABASE_SERVICE_ROLE_KEY, API_KEY: process.env.ZENTER_API_KEY || process.env.ERP_API_KEY });
const configured = () => { const e = env(); return !!(e.URL && e.KEY && e.API_KEY); };

function rest(path, opt = {}) {
  const { URL: U, KEY } = env();
  return fetch(`${U}/rest/v1/${path}`, { ...opt, headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
}
async function json(r) { const t = await r.text(); try { return JSON.parse(t); } catch { return t; } }

const body = req => { let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return null; } } return b && typeof b === 'object' ? b : {}; };

/* invoice row flattened with dealer name/city, looked up by invoice_no or id */
async function findInvoice({ invoice_no, invoice_id }) {
  const q = invoice_id ? `id=eq.${encodeURIComponent(invoice_id)}` : `invoice_no=eq.${encodeURIComponent(invoice_no)}`;
  const r = await rest(`invoices?${q}&select=*,dealers(name,city),transporters:transporter_id(name,whatsapp_no,phone)&limit=1`);
  const rows = await json(r); if (!Array.isArray(rows) || !rows[0]) return null;
  const x = rows[0], d = x.dealers || {}, t = x.transporters || {};
  delete x.dealers; delete x.transporters;
  return { ...x, dealer: d.name, city: d.city, transporter_name: t.name, transporter_phone: t.whatsapp_no || t.phone };
}

/* write the invoice patch, activity log and chat messages */
async function persist(inv, { patch = {}, log = [], messages = [] }) {
  if (Object.keys(patch).length) {
    const r = await rest(`invoices?id=eq.${inv.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    if (!r.ok) throw new Error('Could not update invoice: ' + JSON.stringify(await json(r)));
  }
  if (log.length) await rest('activity_log', { method: 'POST', body: JSON.stringify(log.map(l => ({ invoice_id: inv.id, actor: l.actor, action: l.action, note: l.note || null }))) });
  if (messages.length) {
    const t0 = Date.now(); // keep chat order stable inside one request
    await rest('messages', { method: 'POST', body: JSON.stringify(messages.map((m, i) => ({ invoice_id: inv.id, direction: m.direction, kind: m.kind, body: m.body, media_url: m.media_url || null, created_at: new Date(t0 + i * 400).toISOString() }))) });
  }
}

/* The caller must be a signed-in HQ admin (Supabase access token in the Authorization header). */
async function requireAdmin(req) {
  const { URL: U, KEY } = env(); const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) { req.__authWhy = 'no token sent'; return null; }
  const u = await fetch(`${U}/auth/v1/user`, { headers: { apikey: KEY, Authorization: 'Bearer ' + token } });
  if (!u.ok) { req.__authWhy = 'token rejected by Supabase (HTTP ' + u.status + ')'; return null; } const user = await u.json();
  const p = await json(await rest(`profiles?id=eq.${user.id}&select=role,name&limit=1`));
  if (!Array.isArray(p) || !p[0]) { req.__authWhy = 'no profile row for this user: ' + JSON.stringify(p).slice(0, 160); return null; }
  if (p[0].role !== 'admin') { req.__authWhy = 'profile role is "' + p[0].role + '", not admin'; return null; }
  return { id: user.id, name: p[0].name || 'HQ' };
}

module.exports = { env, configured, rest, json, body, findInvoice, persist, requireAdmin };
