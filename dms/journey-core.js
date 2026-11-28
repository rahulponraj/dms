/* Journey core: the transporter WhatsApp journey as data + one function that applies an event.
   Used by BOTH the Vercel API (api/journey.js, api/notify.js) and the browser demo (demo.js),
   so what you present in the demo is the same logic the live backend runs.
   Works in Node (module.exports) and in the browser (window.JourneyCore). */
(function (root) {
  const TEMPLATES = {
    T1: { name: 'Assignment', when: 'HQ assigns a transporter',
      text: 'New load assigned.\nInvoice {{invoice_no}}\nDealer: {{dealer}}, {{city}}\nUnits: {{units}}\nExpected by: {{expected_date}}\nPlease reply Accept or Reject.', buttons: ['Accept', 'Reject'] },
    T2: { name: 'LR request', when: 'Transporter accepted',
      text: 'Thank you for accepting invoice {{invoice_no}}. Once the load is dispatched, please reply with the LR number and attach a photo of the LR.' },
    T3: { name: 'Status check', when: '12 hours after dispatch, then every 12 hours',
      text: 'Status update for invoice {{invoice_no}} ({{dealer}}). Where is the load now?', buttons: ['In transit', 'Delayed', 'Delivered'] },
    T4: { name: 'Delay reason', when: 'Transporter chose Delayed',
      text: 'Sorry to hear invoice {{invoice_no}} is delayed. Please reply with the reason (vehicle breakdown, traffic, weather, dealer closed or other) and the new expected delivery date.' },
    T5: { name: 'POD request', when: 'Transporter chose Delivered',
      text: 'Thank you for delivering invoice {{invoice_no}}. Please send the stamped POD (photo or PDF), and the Excel file if applicable.' },
    T6: { name: 'Escalation to HQ', when: 'No reply after the reminder',
      text: 'We have not received your reply for invoice {{invoice_no}}. HQ has been notified and will contact you.' },
    T7: { name: 'POD rejected', when: 'HQ rejected the POD',
      text: 'The POD for invoice {{invoice_no}} was rejected: {{note}}. Please send it again.' },
    T8: { name: 'Closed', when: 'HQ approved the POD',
      text: 'Invoice {{invoice_no}} is closed. Thank you.' },
  };

  /* Stages shown on the HQ Journey page, in order. `status` is the invoices.status that means "waiting at this stage". */
  const STAGES = [
    { key: 'assigned',   label: 'Assigned, waiting for Accept / Reject', status: 'assigned',   who: 'Transporter (WhatsApp)', tpl: 'T1' },
    { key: 'accepted',   label: 'Accepted, waiting for LR',              status: 'accepted',   who: 'Transporter (WhatsApp)', tpl: 'T2' },
    { key: 'dispatched', label: 'Dispatched, status checks every 12h',   status: 'dispatched', who: 'Transporter (WhatsApp)', tpl: 'T3' },
    { key: 'in_transit', label: 'In transit / delayed',                  status: 'in_transit', who: 'Transporter (WhatsApp)', tpl: 'T3' },
    { key: 'delivered',  label: 'Delivered, POD with HQ for review',     status: 'delivered',  who: 'HQ (this app)',          tpl: 'T5' },
    { key: 'closed',     label: 'Closed',                                status: 'closed',     who: 'Done',                   tpl: 'T8' },
  ];

  /* Events the Zenter workflow (or the demo simulator) can send. `from` = statuses the event is valid from. */
  const EVENTS = {
    accepted:   { from: ['assigned'] },
    rejected:   { from: ['assigned', 'accepted'] },
    lr:         { from: ['assigned', 'accepted', 'dispatched'] },
    in_transit: { from: ['dispatched', 'in_transit'] },
    delay:      { from: ['dispatched', 'in_transit'] },
    pod:        { from: ['dispatched', 'in_transit', 'delivered'] },
    no_reply:   { from: ['assigned', 'accepted', 'dispatched', 'in_transit', 'delivered'] },
  };
  const OPEN = ['assigned', 'accepted', 'dispatched', 'in_transit', 'delivered'];

  const fill = (s, v) => String(s).replace(/\{\{(\w+)\}\}/g, (_, k) => (v[k] == null || v[k] === '' ? '—' : v[k]));
  function render(code, inv, ctx) {
    const t = TEMPLATES[code]; const v = Object.assign({ invoice_no: inv.invoice_no, dealer: inv.dealer, city: inv.city, units: inv.units, expected_date: inv.expected_date, note: '' }, ctx || {});
    return { direction: 'out', kind: code, body: fill(t.text, v), buttons: t.buttons || null };
  }
  const inMsg = (body, media) => ({ direction: 'in', kind: 'reply', body, media_url: media || null });
  const todayIso = () => new Date().toISOString().slice(0, 10);
  const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

  /* inv: invoice row plus dealer, city (for message text). Returns {ok, patch, log, messages} or {ok:false, error, status}. */
  function applyEvent(inv, event, d, actor) {
    d = d || {}; actor = actor || 'WhatsApp · transporter';
    const E = EVENTS[event]; if (!E) return { ok: false, status: 400, error: 'Unknown event "' + event + '". Use: ' + Object.keys(EVENTS).join(', ') };
    if (!E.from.includes(inv.status)) {
      // Duplicate / late webhooks must not break the flow: treat "already past this step" as a harmless no-op.
      const order = ['assigned', 'accepted', 'dispatched', 'in_transit', 'delivered', 'closed'];
      if (['accepted', 'lr', 'in_transit'].includes(event) && order.indexOf(inv.status) > order.indexOf(E.from[E.from.length - 1])) return { ok: true, noop: true, patch: {}, log: [], messages: [] };
      return { ok: false, status: 409, error: 'Invoice ' + inv.invoice_no + ' is "' + inv.status + '", so "' + event + '" is not valid now.' };
    }
    const patch = {}, log = [], messages = [];
    if (event === 'accepted') {
      patch.status = 'accepted'; if (d.discrepancy) patch.discrepancy = d.discrepancy;
      messages.push(inMsg('Accept')); messages.push(render('T2', inv));
      log.push({ actor, action: 'Accepted invoice', note: d.discrepancy || null });
    }
    if (event === 'rejected') {
      patch.status = 'rejected'; patch.reject_reason = d.reason || d.reply || null;
      messages.push(inMsg('Reject' + (d.reason ? ': ' + d.reason : '')));
      log.push({ actor, action: 'Rejected by transporter', note: d.reason || null });
    }
    if (event === 'lr') {
      const lr = String(d.lr_no || '').trim(); if (!lr) return { ok: false, status: 400, error: 'lr_no is required for the "lr" event.' };
      Object.assign(patch, { status: 'dispatched', lr_no: lr, dispatch_date: todayIso() }); if (d.media_url) patch.lr_url = d.media_url;
      if (inv.status === 'assigned') log.push({ actor, action: 'Accepted invoice', note: 'implied by LR' });
      messages.push(inMsg('LR ' + lr, d.media_url)); log.push({ actor, action: 'LR updated and dispatched', note: lr });
    }
    if (event === 'in_transit') {
      patch.status = 'in_transit'; messages.push(inMsg('In transit')); log.push({ actor, action: 'Marked in transit' });
    }
    if (event === 'delay') {
      const reason = String(d.reason || d.reply || '').trim(); if (!reason) return { ok: false, status: 400, error: 'reason is required for the "delay" event.' };
      if (d.revised_date && !isDate(d.revised_date)) return { ok: false, status: 400, error: 'revised_date must be YYYY-MM-DD.' };
      patch.delay_reason = reason; if (d.revised_date) patch.revised_date = d.revised_date; if (inv.status === 'dispatched') patch.status = 'in_transit';
      messages.push(inMsg('Delayed')); messages.push(render('T4', inv)); messages.push(inMsg(reason + (d.revised_date ? ' · new date ' + d.revised_date : '')));
      log.push({ actor, action: 'Delay reported', note: reason + (d.revised_date ? ' · new date ' + d.revised_date : '') });
    }
    if (event === 'pod') {
      if (!d.media_url) return { ok: false, status: 400, error: 'media_url (the POD file link) is required for the "pod" event.' };
      // Zenter currently passes the text "[Image received]" instead of a file link; only keep real links/paths as the POD file.
      const mu = String(d.media_url).trim(), isLink = /^(https?:\/\/|[\w.-]+\/)/.test(mu);
      Object.assign(patch, { status: 'delivered', pod_url: isLink ? mu : null, pod_status: 'pending', pod_note: isLink ? null : 'POD image received on WhatsApp. Open this transporter\'s chat in Zenter to view it.', delivery_date: todayIso(), escalated: false });
      if (d.excel_url) patch.excel_url = d.excel_url;
      messages.push(inMsg('Delivered')); messages.push(render('T5', inv)); messages.push(inMsg('POD attached' + (d.excel_url ? ' + Excel' : ''), isLink ? mu : null));
      log.push({ actor, action: 'Delivered, POD uploaded', note: d.excel_url ? 'Excel also received' : null });
    }
    if (event === 'no_reply') {
      const step = d.step || 'reply';
      Object.assign(patch, { escalated: true, escalation_note: 'No reply from transporter at step: ' + step });
      messages.push(render('T6', inv)); log.push({ actor: 'Workflow', action: 'ALERT: no reply from transporter', note: 'Step: ' + step });
    }
    return { ok: true, patch, log, messages };
  }

  /* HQ-side events (called from the app via api/notify.js). */
  function applyHQ(inv, kind, d) {
    d = d || {};
    if (kind === 'assigned') return { ok: true, messages: [render('T1', inv)] };
    if (kind === 'pod_rejected') return { ok: true, messages: [render('T7', inv, { note: d.note || 'please check the stamp is visible' })] };
    if (kind === 'pod_approved') return { ok: true, messages: [render('T8', inv)] };
    return { ok: false, status: 400, error: 'Unknown notification "' + kind + '".' };
  }

  const api = { TEMPLATES, STAGES, EVENTS, OPEN, render, applyEvent, applyHQ };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.JourneyCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
