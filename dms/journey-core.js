/* Journey core: the transporter WhatsApp journey as data + one function that applies an event.
   Used by BOTH the Vercel API (api/journey.js, api/notify.js) and the browser demo (demo.js),
   so what you present in the demo is the same logic the live backend runs.
   Works in Node (module.exports) and in the browser (window.JourneyCore). */
(function (root) {
  /* WhatsApp texts the transporter sees (Malayalam). Invoice / LR numbers and dates stay as they are. */
  const TEMPLATES = {
    T1: { name: 'Assignment', when: 'HQ assigns a transporter',
      text: 'പുതിയ ലോഡ് നൽകിയിരിക്കുന്നു.\nഇൻവോയ്സ് {{invoice_no}}\nഡീലർ: {{place}}\nയൂണിറ്റുകൾ: {{units}}\nഡെലിവറി തീയതി: {{expected_date}}\nസ്വീകരിക്കുന്നോ നിരസിക്കുന്നോ എന്ന് മറുപടി നൽകുക.', buttons: ['സ്വീകരിക്കുന്നു', 'നിരസിക്കുന്നു'] },
    T2: { name: 'LR request', when: 'Transporter accepted',
      text: 'ഇൻവോയ്സ് {{invoice_no}} സ്വീകരിച്ചതിന് നന്ദി ✅ ലോഡ് ഡിസ്പാച്ച് ചെയ്ത ശേഷം താഴെയുള്ള ഫോമിൽ LR നമ്പർ നൽകുക.' },
    T3: { name: 'Status check', when: 'After dispatch, then every 12 hours (sent by the DMS)',
      text: 'സ്റ്റാറ്റസ് ചെക്ക്: ഇൻവോയ്സ് {{invoice_no}} ({{dealer}}). ഈ ലോഡ് ഇപ്പോൾ എവിടെയാണ്?', buttons: ['യാത്രയിൽ', 'വൈകുന്നു', 'ഡെലിവർ ചെയ്തു', 'മറ്റൊരു ലോഡ്', 'HQ-യെ ബന്ധപ്പെടുക'] },
    T4: { name: 'Delay form', when: 'Transporter chose Delayed',
      text: 'വൈകുന്നതിൽ ഖേദിക്കുന്നു. താഴെയുള്ള ഫോമിൽ കാരണവും പുതിയ ഡെലിവറി തീയതിയും നൽകുക. ഒന്നിലധികം ലോഡുകൾ വൈകുന്നുണ്ടെങ്കിൽ ലിസ്റ്റിലെ നമ്പറുകൾ ടൈപ്പ് ചെയ്യുക (ഉദാ: 1,3 അല്ലെങ്കിൽ all). HQ ഡീലറെ അറിയിക്കും.' },
    T5: { name: 'POD form', when: 'Transporter chose Delivered',
      text: 'ഡെലിവർ ചെയ്തതിന് നന്ദി ✅ താഴെയുള്ള ഫോമിൽ ഡീലർ ഒപ്പിട്ട് സീൽ ചെയ്ത POD-യുടെ വ്യക്തമായ ഫോട്ടോ ചേർക്കുക. ഒന്നിലധികം ലോഡുകൾ ആണെങ്കിൽ ലിസ്റ്റിലെ നമ്പറുകൾ ടൈപ്പ് ചെയ്യുക (ഉദാ: 1,3 അല്ലെങ്കിൽ all), അവയുടെ POD-കൾ ഒരേ ഫോട്ടോയിൽ ഉൾപ്പെടുത്തുക.' },
    T6: { name: 'Escalation to HQ', when: 'No reply after the reminder',
      text: 'ഇൻവോയ്സ് {{invoice_no}}-നെക്കുറിച്ച് നിങ്ങളുടെ മറുപടി ലഭിച്ചിട്ടില്ല. HQ-യെ അറിയിച്ചിട്ടുണ്ട്, അവർ നിങ്ങളെ ബന്ധപ്പെടും.' },
    T7: { name: 'POD rejected', when: 'HQ rejected the POD',
      text: 'ഇൻവോയ്സ് {{invoice_no}}-ന്റെ POD സ്വീകരിച്ചില്ല: {{note}}. ദയവായി വീണ്ടും അയയ്ക്കുക.' },
    T8: { name: 'Closed', when: 'HQ approved the POD',
      text: 'ഇൻവോയ്സ് {{invoice_no}} പൂർത്തിയായി. നന്ദി.' },
    T9: { name: 'Talk to HQ', when: 'Transporter tapped Talk to HQ',
      text: 'HQ-യെ അറിയിച്ചിട്ടുണ്ട്, ഉടൻ നിങ്ങളെ വിളിക്കും. നിങ്ങളുടെ ലോഡുകൾ: {{loads}}.{{hq_line}}' },
    T10: { name: 'In transit form', when: 'Transporter chose In transit',
      text: 'ഏതൊക്കെ ലോഡുകളാണ് യാത്രയിലുള്ളത്? താഴെയുള്ള ഫോമിൽ ലിസ്റ്റിലെ നമ്പറുകൾ ടൈപ്പ് ചെയ്യുക (ഉദാ: 1,2 അല്ലെങ്കിൽ all). ഈ മെസേജിലെ ലോഡിന് മാത്രമാണെങ്കിൽ ഒഴിച്ചിടുക.' },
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
    const t = TEMPLATES[code]; const v = Object.assign({ invoice_no: inv.invoice_no, dealer: inv.dealer, city: inv.city, place: [inv.dealer, inv.city].filter(Boolean).join(', '), units: inv.units, expected_date: inv.expected_date, note: '' }, ctx || {});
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
      patch.status = 'in_transit'; messages.push(inMsg('In transit')); messages.push(render('T10', inv)); log.push({ actor, action: 'Marked in transit' });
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
  const LOAD_STATE = { assigned: 'സ്വീകരിക്കാൻ ബാക്കി', accepted: 'LR ബാക്കി', dispatched: 'ഡിസ്പാച്ച് ചെയ്തു', in_transit: 'യാത്രയിൽ', delivered: 'ഡെലിവർ ചെയ്തു' };
  /* all = every load in the status loop (oldest first). Lists them all, then asks about the one at position pos. */
  function loadMessage(inv, pos, total, all) {
    const head = 'ഇൻവോയ്സ് ' + inv.invoice_no + ' (' + [inv.dealer, inv.city].filter(Boolean).join(', ') + ')' + (inv.lr_no ? ', LR ' + inv.lr_no : '');
    if (!(total > 1)) return 'സ്റ്റാറ്റസ് ചെക്ക്: ' + head + '. ഈ ലോഡ് ഇപ്പോൾ എവിടെയാണ്?';
    const list = (all || []).map((x, i) => (i + 1) + '. ' + x.invoice_no + ' - ' + (LOAD_STATE[x.status] || x.status) + (x.id === inv.id ? '  ← ഇത്' : '')).join('\n');
    return 'നിങ്ങൾക്ക് ' + total + ' ഓപ്പൺ ലോഡുകൾ ഉണ്ട്' + (list ? ':\n' + list : '.') + '\n\nസ്റ്റാറ്റസ് ചെക്ക് (' + pos + '/' + total + '): ' + head + '. ഈ ലോഡ് ഇപ്പോൾ എവിടെയാണ്?\n'
      + 'ഒന്നിലധികം ലോഡുകൾക്ക് ഒരുമിച്ച്: സ്റ്റാറ്റസ് തിരഞ്ഞെടുത്ത് ഫോമിൽ ലോഡ് നമ്പറുകൾ ടൈപ്പ് ചെയ്യുക (ഉദാ: 1,3 അല്ലെങ്കിൽ all).\n'
      + 'മറ്റൊരു ലോഡ് തിരഞ്ഞെടുക്കാൻ "മറ്റൊരു ലോഡ്" ടാപ്പ് ചെയ്യുക. നിങ്ങളുടെ മറുപടിക്ക് ശേഷം അടുത്ത ലോഡിനെക്കുറിച്ച് ചോദിക്കും.';
  }
  /* Reply after the transporter's answer (In transit / Delay / POD), shown on WhatsApp and in the DMS chat. */
  function doneMessage(event, done, info) {
    info = info || {}; const list = done.join(', ');
    let m = !done.length ? 'ഒന്നും അപ്ഡേറ്റ് ചെയ്തില്ല.'
      : event === 'in_transit' ? 'ശരി 👍 യാത്രയിലാണെന്ന് രേഖപ്പെടുത്തി: ' + list + '.'
      : event === 'delay' ? 'ശരി, വൈകുന്നതായി രേഖപ്പെടുത്തി: ' + list + '.' + (info.date ? ' പുതിയ ഡെലിവറി തീയതി: ' + info.date + '.' : '') + ' HQ ഡീലറെ അറിയിക്കും.'
      : event === 'pod' ? 'നന്ദി! ✅ ഡെലിവർ ചെയ്തതായി രേഖപ്പെടുത്തി: ' + list + '. HQ POD പരിശോധിക്കും.'
      : event === 'lr' ? 'നന്ദി! ഇൻവോയ്സ് ' + list + '-ന്റെ LR ' + (info.lr || '') + ' രേഖപ്പെടുത്തി, ലോഡ് ഡിസ്പാച്ച് ചെയ്തതായി മാർക്ക് ചെയ്തു.'
      : event === 'rejected' ? 'ശരി, ഇൻവോയ്സ് ' + list + ' നിരസിച്ചതായി HQ-യെ അറിയിച്ചു.'
      : 'ശരി, രേഖപ്പെടുത്തി: ' + list + '.';
    if (info.unknown && info.unknown.length) m += ' കണ്ടെത്താനായില്ല: ' + info.unknown.join(', ') + '.';
    if (info.failed && info.failed.length) m += ' അപ്ഡേറ്റ് ചെയ്തില്ല: ' + info.failed.join('; ');
    return m;
  }
  const NO_LOADS = 'ഇപ്പോൾ നിങ്ങൾക്ക് ഓപ്പൺ ലോഡുകളൊന്നുമില്ല. നന്ദി!';

  /* "TEST/0007 (in transit), TEST/0009 (dispatched)" for the Talk to HQ reply and alert. */
  const loadList = loads => loads.map(x => x.invoice_no + ' (' + (LOAD_STATE[x.status] || x.status) + ')').join(', ');
  /* "Call HQ" line from the HQ contact settings. */
  function hqLine(st) {
    st = st || {}; const nums = [st.hq_phone, st.hq_phone_alt].filter(x => String(x || '').trim()).join(' or ');
    return nums ? ' അടിയന്തരമാണെങ്കിൽ HQ-യെ വിളിക്കുക: ' + nums + (st.hq_hours ? ' (' + st.hq_hours + ')' : '') + '.' + (st.hq_note ? ' ' + st.hq_note : '') : '';
  }

  /* HQ-side events (called from the app via api/notify.js). */
  function applyHQ(inv, kind, d) {
    d = d || {};
    if (kind === 'assigned') return { ok: true, messages: [render('T1', inv)] };
    if (kind === 'pod_rejected') return { ok: true, messages: [render('T7', inv, { note: d.note || 'please check the stamp is visible' })] };
    if (kind === 'pod_approved') return { ok: true, messages: [render('T8', inv)] };
    return { ok: false, status: 400, error: 'Unknown notification "' + kind + '".' };
  }

  const api = { TEMPLATES, STAGES, EVENTS, OPEN, LOOP, render, applyEvent, applyHQ, loadMessage, doneMessage, NO_LOADS, loadList, hqLine, dateFromText, cleanLR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.JourneyCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
