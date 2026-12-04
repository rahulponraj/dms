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
  const t0 = Date.now(); // keep chat order stable inside one request
  await Promise.all([
    log.length && rest('activity_log', { method: 'POST', body: JSON.stringify(log.map(l => ({ invoice_id: inv.id, actor: l.actor, action: l.action, note: l.note || null }))) }),
    messages.length && rest('messages', { method: 'POST', body: JSON.stringify(messages.map((m, i) => ({ invoice_id: inv.id, direction: m.direction, kind: m.kind, body: m.body, media_url: m.media_url || null, created_at: new Date(t0 + i * 400).toISOString() }))) }),
  ]);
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

/* ---- one conversation per transporter ---- */
const digits = v => String(v || '').replace(/\D/g, '');
const samePhone = (a, b) => { a = digits(a); b = digits(b); return !!a && !!b && (a === b || a.slice(-10) === b.slice(-10)); };

async function getSettings() {
  const r = await json(await rest('app_settings?select=key,value')); const o = {};
  if (Array.isArray(r)) r.forEach(x => { o[x.key] = x.value || ''; }); return o;
}
async function transporterByPhone(phone) {
  const r = await json(await rest('transporters?select=id,name,whatsapp_no,phone,current_invoice_id'));
  return Array.isArray(r) ? r.find(t => samePhone(t.whatsapp_no || t.phone, phone)) || null : null;
}
/* This transporter's invoices in the given statuses, oldest first (stable order for "1 of 3"). */
async function invoicesOf(tid, statuses) {
  const r = await json(await rest(`invoices?transporter_id=eq.${tid}&status=in.(${statuses.join(',')})&select=*,dealers(name,city)&order=created_at.asc,invoice_no.asc`));
  return Array.isArray(r) ? r.map(x => { const d = x.dealers || {}; delete x.dealers; return { ...x, dealer: d.name, city: d.city }; }) : [];
}
async function setCurrent(tid, invId) { await rest(`transporters?id=eq.${tid}`, { method: 'PATCH', body: JSON.stringify({ current_invoice_id: invId }) }); }

/* Zenter External Trigger (start / stop the transporter's journey run). */
async function zenter(payload) {
  const url = process.env.ZENTER_TRIGGER_URL, k = process.env.ZENTER_ORG_API_KEY || process.env.ZENTER_TRIGGER_TOKEN;
  if (!url) return { sent: false, reason: 'Zenter URL not configured yet' };
  try { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(k ? { 'x-api-key': k } : {}) }, body: JSON.stringify(payload) });
    const t = await r.text(); return { sent: r.ok, http: r.status, detail: r.ok ? '' : t.slice(0, 200) };
  } catch (e) { return { sent: false, reason: e.message }; }
}
const FLOW = () => process.env.ZENTER_FLOW_KEY || 'dms_transporter_journey';
const STATUS_FLOW = () => process.env.ZENTER_STATUS_FLOW_KEY || 'dms_status_check';
const stopJourney = phone => zenter({ flow_key: FLOW(), action: 'stop', phone: digits(phone) });
const stopStatus = phone => zenter({ flow_key: STATUS_FLOW(), action: 'stop', phone: digits(phone) });
/* Start the journey for one invoice (T1 Accept/Reject, then the LR). Any older journey or status-check run for this
   phone is stopped first. Status checks are NOT part of this run: the DMS sends them (see sendStatusCheck / api/tick). */
async function startJourney(inv, kind, message, note) {
  const phone = digits(inv.transporter_phone), st = await getSettings();
  await stopStatus(phone); await stopJourney(phone);
  return zenter({ flow_key: FLOW(), phone, action: 'start', name: inv.transporter_name || undefined, event_id: inv.id + ':' + kind + ':' + Date.now(),
    variables: { invoice_no: inv.invoice_no, transporter: inv.transporter_name, dealer: inv.dealer, city: inv.city || '', place: [inv.dealer, inv.city].filter(Boolean).join(', '), units: inv.units, expected_date: inv.expected_date,
      message, kind, note: note || '', phone, hq_phone: st.hq_phone || '', hq_line: require('../journey-core.js').hqLine(st) } });
}
/* A transporter is "busy" while a load waits for Accept or LR: a new load's WhatsApp would interrupt that step, so it queues. */
async function busyWith(tid, exceptId) { return (await invoicesOf(tid, ['assigned', 'accepted'])).filter(i => i.id !== exceptId && !i.wa_queued); }
/* Send the next queued load once the transporter is free. */
async function releaseQueue(tid) {
  if (!tid) return null;
  if ((await busyWith(tid)).length) return null;
  const q = (await invoicesOf(tid, ['assigned'])).filter(i => i.wa_queued)[0]; if (!q) return null;
  const inv = await findInvoice({ invoice_id: q.id }); const J = require('../journey-core.js');
  const m = J.applyHQ(inv, 'assigned', {}).messages;
  const z = await startJourney(inv, 'assigned', m[0].body);
  await rest(`invoices?id=eq.${q.id}`, { method: 'PATCH', body: JSON.stringify({ wa_queued: false }) });
  await persist(inv, { messages: m, log: [{ actor: 'Workflow', action: (z.sent ? 'WhatsApp sent: ' : 'WhatsApp not sent: ') + 'T1', note: z.sent ? 'Queued load sent after the previous one was answered' : String(z.reason || z.detail || '').slice(0, 160) }] });
  return { invoice_no: inv.invoice_no, sent: z.sent };
}

/* ---- status checks, driven by the DMS ----
   Every load in the status loop (dispatched / in transit) has wa_checked_at: when the transporter (or HQ for them) last
   reported on it. A load is "due" when that is older than DMS_CHECK_MINUTES (default 720 = 12 hours).
   transporters.next_check_at says when to send the next status check; api/tick (called every minute) sends it. */
const CHECK_MIN = () => Math.max(1, Number(process.env.DMS_CHECK_MINUTES) || 720);
// after an answer, the next due load (or a queued new load) comes two minutes later: Zenter sends its confirmation after a
// one-minute wait, and starting a new run for this phone before that would cancel the confirmation
const NEXT_GAP_MIN = 2;
const minutesFrom = (t, min) => new Date(new Date(t).getTime() + min * 60000).toISOString();
const isDue = (inv, now = Date.now()) => !inv.wa_checked_at || now - new Date(inv.wa_checked_at).getTime() >= CHECK_MIN() * 60000 - 30000;
/* oldest report first, never-reported first of all, then oldest load */
const byCheck = (a, b) => (a.wa_checked_at || '') < (b.wa_checked_at || '') ? -1 : (a.wa_checked_at || '') > (b.wa_checked_at || '') ? 1 : (a.created_at < b.created_at ? -1 : 1);
const LOOP_ST = ['dispatched', 'in_transit'];
async function setNextCheck(tid, iso) { await rest(`transporters?id=eq.${tid}`, { method: 'PATCH', body: JSON.stringify({ next_check_at: iso }) }); }
/* After a report on one load: ask about the next due load in a minute, or wait until the oldest report is due again. */
async function planNextCheck(tid) {
  if (!tid) return null;
  const loads = await invoicesOf(tid, LOOP_ST); let at = null;
  if (loads.some(x => isDue(x))) at = minutesFrom(Date.now(), NEXT_GAP_MIN);
  else if (loads.length) at = minutesFrom([...loads].sort(byCheck)[0].wa_checked_at, CHECK_MIN());
  await setNextCheck(tid, at); return at;
}
/* A load is queued behind the one just answered: let api/tick send it after the gap (not now, see NEXT_GAP_MIN). */
async function planRelease(tid) {
  if (!tid || !(await invoicesOf(tid, ['assigned'])).some(i => i.wa_queued)) return null;
  const soon = minutesFrom(Date.now(), NEXT_GAP_MIN);
  const t = (await json(await rest(`transporters?id=eq.${tid}&select=next_check_at`)))[0] || {};
  const at = t.next_check_at && t.next_check_at < soon ? t.next_check_at : soon;
  await setNextCheck(tid, at); return at;
}
/* Send one status check now: picks the load reported on longest ago, makes it the current load, starts the status flow. */
async function sendStatusCheck(t) {
  const loads = (await invoicesOf(t.id, LOOP_ST)).sort(byCheck);
  if (!loads.length) { await setNextCheck(t.id, null); return { sent: false, reason: 'no open loads' }; }
  const pick = loads[0]; await setCurrent(t.id, pick.id);
  await setNextCheck(t.id, minutesFrom(Date.now(), CHECK_MIN()));   // no answer: ask again after the check interval
  const phone = digits(t.whatsapp_no || t.phone), st = await getSettings();
  await stopStatus(phone);
  const z = await zenter({ flow_key: STATUS_FLOW(), phone, action: 'start', name: t.name || undefined, event_id: 'chk:' + t.id + ':' + Date.now(),
    variables: { phone, transporter: t.name, invoice_no: pick.invoice_no, hq_line: require('../journey-core.js').hqLine(st) } });
  await persist(pick, { log: [{ actor: 'Workflow', action: (z.sent ? 'WhatsApp sent: ' : 'WhatsApp not sent: ') + 'status check', note: z.sent ? (loads.length > 1 ? loads.length + ' open loads' : null) : String(z.reason || z.detail || '').slice(0, 160) }] });
  return { sent: z.sent, invoice_no: pick.invoice_no };
}

/* Lets the app also call the API when it is opened from a local copy (http://localhost / 127.0.0.1). Returns true for a preflight. */
function cors(req, res) {
  const o = req.headers.origin || '';
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) {
    res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization'); res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  return false;
}

module.exports = { cors, env, configured, rest, json, body, findInvoice, persist, requireAdmin, digits, samePhone, getSettings, transporterByPhone, invoicesOf, setCurrent, zenter, stopJourney, stopStatus, startJourney, busyWith, releaseQueue, planRelease,
  CHECK_MIN, isDue, byCheck, setNextCheck, planNextCheck, sendStatusCheck };
