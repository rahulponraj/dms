/* Journey core: the transporter WhatsApp journey as data + one function that applies an event.
   Used by BOTH the Vercel API (api/journey.js, api/notify.js) and the browser demo (demo.js),
   so what you present in the demo is the same logic the live backend runs.
   Works in Node (module.exports) and in the browser (window.JourneyCore). */
(function (root) {
  const TEMPLATES = {
    T1: { name: 'Assignment', when: 'HQ assigns a transporter',
      text: 'New load assigned.\nInvoice {{invoice_no}}\nDealer: {{dealer}}, {{city}}\nUnits: {{units}}\nExpected by: {{expected_date}}\nPlease reply Accept or Reject.', buttons: ['Accept', 'Reject'] },
    T2: { name: 'LR request', when: 'Transporter accepted',
      text: 'Thank you for accepting invoice {{invoice_no}}. Once the load is dispatched, type the LR number (letters and digits only, no spaces). You will be asked to confirm it.' },
    T3: { name: 'Status check', when: '12 hours after dispatch, then every 12 hours',
      text: 'Status update for invoice {{invoice_no}} ({{dealer}}). Where is the load now?', buttons: ['In transit', 'Delayed', 'Delivered'] },
    T4: { name: 'Delay reason', when: 'Transporter chose Delayed',
      text: 'Sorry to hear invoice {{invoice_no}} is delayed. Please choose the reason, then the new delivery date.', buttons: ['Vehicle breakdown', 'Traffic / weather', 'Dealer closed', 'Other'] },
    T5: { name: 'POD request', when: 'Transporter chose Delivered',
      text: 'Thank you for delivering invoice {{invoice_no}}. Please send the stamped POD (photo or PDF), and the Excel file if applicable.' },
    T6: { name: 'Escalation to HQ', when: 'No reply after the reminder',
      text: 'We have not received your reply for invoice {{invoice_no}}. HQ has been notified and will contact you.' },
    T7: { name: 'POD rejected', when: 'HQ rejected the POD',
      text: 'The POD for invoice {{invoice_no}} was rejected: {{note}}. Please send it again.' },
    T8: { name: 'Closed', when: 'HQ approved the POD',
      text: 'Invoice {{invoice_no}} is closed. Thank you.' },
    T9: { name: 'Talk to HQ', when: 'Transporter tapped Talk to HQ',
      text: 'HQ has been alerted and will call you shortly about your loads: {{loads}}.{{hq_line}}' },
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
    delay_reason: { from: ['dispatched', 'in_transit'] },
    delay:      { from: ['dispatched', 'in_transit'] },
    pod:        { from: ['dispatched', 'in_transit', 'delivered'] },
    no_reply:   { from: ['assigned', 'accepted', 'dispatched', 'in_transit', 'delivered'] },
    help:       { from: ['assigned', 'accepted', 'dispatched', 'in_transit', 'delivered'] },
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
  const addDays = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  /* Turns an option the transporter tapped ("Tomorrow", "In 2 days", "Next week", "2026-12-04") into a date. Returns null if unknown. */
  function dateFromText(t) {
    t = String(t || '').toLowerCase(); let m;
    if ((m = t.match(/(\d{4}-\d{2}-\d{2})/))) return m[1];
    if (/today/.test(t)) return addDays(0); if (/tomorrow/.test(t)) return addDays(1);
    if (/next week|in a week|1 week/.test(t)) return addDays(7);
    if ((m = t.match(/(\d+)\s*\+?\s*day/))) return addDays(Math.min(+m[1], 30));
    return null;
  }
  /* LR numbers are typed by hand: clean them up and reject obvious typos instead of saving junk. */
  function cleanLR(v) { const x = String(v || '').toUpperCase().replace(/\s+/g, ''); return /^[A-Z0-9][A-Z0-9\-\/]{2,24}$/.test(x) ? x : null; }

  /* inv: invoice row plus dealer, city (for message text). Returns {ok, patch, log, messages} or {ok:false, error, status}. */
  const clean = v => { const t = String(v == null ? '' : v).trim(); return /\{\{[^}]*\}\}/.test(t) ? '' : t; };   // an unfilled Zenter variable arrives as the literal text "{{name}}"
  function applyEvent(inv, event, d, actor) {
    d = Object.assign({}, d || {}); actor = actor || 'WhatsApp · transporter';
    ['reason', 'reply', 'revised_text', 'revised_date', 'lr_no', 'media_url', 'excel_url'].forEach(k => { if (k in d) d[k] = clean(d[k]); });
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
      patch.status = 'rejected'; patch.reject_reason = String(d.reason || d.reply || '').trim() || null;
      messages.push(inMsg('Reject' + (d.reason ? ': ' + d.reason : '')));
      log.push({ actor, action: 'Rejected by transporter', note: d.reason || null });
    }
    if (event === 'lr') {
      if (!String(d.lr_no || '').trim()) return { ok: false, status: 400, error: 'lr_no is required for the "lr" event.' };
      const lr = cleanLR(d.lr_no); if (!lr) return { ok: false, status: 422, error: 'lr_no "' + d.lr_no + '" does not look like an LR number (3-25 letters, digits, - or /). Ask the transporter to type it again.' };
      Object.assign(patch, { status: 'dispatched', lr_no: lr, dispatch_date: todayIso() }); if (d.media_url) patch.lr_url = d.media_url;
      if (inv.status === 'assigned') log.push({ actor, action: 'Accepted invoice', note: 'implied by LR' });
      messages.push(inMsg('LR ' + lr, d.media_url)); log.push({ actor, action: 'LR updated and dispatched', note: lr });
    }
    if (event === 'in_transit') {
      patch.status = 'in_transit'; messages.push(inMsg('In transit')); log.push({ actor, action: 'Marked in transit' });
    }
    if (event === 'delay_reason') {
      const reason = String(d.reason || d.reply || '').trim(); if (!reason) return { ok: false, status: 400, error: 'reason is required for the "delay_reason" event.' };
      patch.delay_reason = reason; if (inv.status === 'dispatched') patch.status = 'in_transit';
      messages.push(inMsg('Delayed')); messages.push(render('T4', inv)); messages.push(inMsg(reason));
      log.push({ actor, action: 'Delay reason', note: reason });
    }
    if (event === 'delay') {
      const reason = String(d.reason || d.reply_reason || inv.delay_reason || '').trim(); if (!reason) return { ok: false, status: 400, error: 'No delay reason yet. Send "delay_reason" first, or include reason.' };
      if (d.revised_date && !isDate(d.revised_date)) return { ok: false, status: 400, error: 'revised_date must be YYYY-MM-DD.' };
      const rd = d.revised_date || dateFromText(d.revised_text || ''), when = d.revised_text ? String(d.revised_text) : rd;
      patch.delay_reason = reason; if (rd) patch.revised_date = rd; if (inv.status === 'dispatched') patch.status = 'in_transit';
      messages.push(inMsg('Delayed')); messages.push(render('T4', inv)); messages.push(inMsg(reason + (when ? ' · ' + when : '')));
      log.push({ actor, action: 'Delay reported', note: reason + (rd ? ' · new date ' + rd : when ? ' · ' + when : '') });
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
    if (event === 'help') {
      const loads = d.loads || inv.invoice_no;
      Object.assign(patch, { escalated: true, escalation_note: 'Transporter asked HQ for help on WhatsApp. Call them back. Open loads: ' + loads });
      messages.push(inMsg('Talk to HQ')); messages.push(render('T9', inv, { hq_line: d.hq_line || '', loads }));
      log.push({ actor, action: 'ALERT: transporter asked HQ for help' });
    }
    return { ok: true, patch, log, messages };
  }

  /* One WhatsApp conversation per transporter: loads that get the 12-hour status check, in a stable order. */
  const LOOP = ['dispatched', 'in_transit'];
  /* Text for the status check about one load, telling the transporter how many loads are open. */
  const LOAD_STATE = { assigned: 'waiting for Accept', accepted: 'waiting for LR', dispatched: 'dispatched', in_transit: 'in transit', delivered: 'delivered' };
  /* all = every load in the status loop (oldest first). Lists them all, then asks about the one at position pos. */
  function loadMessage(inv, pos, total, all) {
    const head = 'Status check for invoice ' + inv.invoice_no + ' (' + [inv.dealer, inv.city].filter(Boolean).join(', ') + ')' + (inv.lr_no ? ', LR ' + inv.lr_no : '') + '.';
    if (!(total > 1)) return head + ' Where is this load now?';
    const list = (all || []).map((x, i) => (i + 1) + '. ' + x.invoice_no + ' - ' + (LOAD_STATE[x.status] || x.status) + (x.id === inv.id ? '  <- this one' : '')).join('\n');
    return 'You have ' + total + ' open loads' + (list ? ':\n' + list : '.') + '\n\n' + head + ' (' + pos + ' of ' + total + ') Where is this load now?\nAfter your answer I will ask about the next one. Tap "Other load" to choose a different load now.\nSeveral loads at once? Tap "All in transit", or choose Delayed / Delivered and type the load numbers (e.g. 1,3 or all).';
  }
  /* "TEST/0007 (in transit), TEST/0009 (dispatched)" for the Talk to HQ reply and alert. */
  const loadList = loads => loads.map(x => x.invoice_no + ' (' + (LOAD_STATE[x.status] || x.status) + ')').join(', ');
  /* "Call HQ" line from the HQ contact settings. */
  function hqLine(st) {
    st = st || {}; const nums = [st.hq_phone, st.hq_phone_alt].filter(x => String(x || '').trim()).join(' or ');
    return nums ? ' Urgent? Call HQ on ' + nums + (st.hq_hours ? ' (' + st.hq_hours + ')' : '') + '.' + (st.hq_note ? ' ' + st.hq_note : '') : '';
  }

  /* HQ-side events (called from the app via api/notify.js). */
  function applyHQ(inv, kind, d) {
    d = d || {};
    if (kind === 'assigned') return { ok: true, messages: [render('T1', inv)] };
    if (kind === 'pod_rejected') return { ok: true, messages: [render('T7', inv, { note: d.note || 'please check the stamp is visible' })] };
    if (kind === 'pod_approved') return { ok: true, messages: [render('T8', inv)] };
    return { ok: false, status: 400, error: 'Unknown notification "' + kind + '".' };
  }

  const api = { TEMPLATES, STAGES, EVENTS, OPEN, LOOP, render, applyEvent, applyHQ, loadMessage, loadList, hqLine, dateFromText, cleanLR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.JourneyCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
