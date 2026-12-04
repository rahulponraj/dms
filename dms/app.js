/* API server: same site on Vercel; a local copy (localhost) calls the live server. */
const API_BASE = /\.vercel\.app$/.test(location.hostname) ? '' : (DMS_CONFIG.API_BASE || 'https://dms-green-three.vercel.app');
let sb = supabase.createClient(DMS_CONFIG.SUPABASE_URL, DMS_CONFIG.SUPABASE_ANON_KEY);
const $ = s => document.querySelector(s), today = () => new Date().toISOString().slice(0,10);
const STEPS = [['imported','Imported'],['assigned','Assigned'],['accepted','Accepted'],['dispatched','Dispatched'],['in_transit','In transit'],['delivered','Delivered'],['closed','Closed']];
let me, invoices = [], dealers = [], transporters = [], settings = {}, tab, filter = {q:'',s:'',t:'',d:''};
const toast = m => { const t=$('#toast'); t.textContent=m; t.classList.add('on'); setTimeout(()=>t.classList.remove('on'),2600); };
const fmt = d => d ? new Date(d+'T00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}) : '—';
const due = i => i.revised_date || i.expected_date;
const overdue = i => !['delivered','closed'].includes(i.status) && due(i) && due(i) < today();
const dName = id => dealers.find(d=>d.id===id)?.name || '—', tName = id => transporters.find(t=>t.id===id)?.name || '—';
const esc = s => String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const LABEL = {...Object.fromEntries(STEPS), rejected:'Rejected by transporter'};
const pill = i => i.status==='rejected' ? `<span class="pill rejected">Rejected by transporter</span>` : overdue(i) ? `<span class="pill overdue">Overdue</span>` : `<span class="pill ${i.status}">${LABEL[i.status]||i.status}</span>`;

$('#loginBtn').onclick = async () => {
  const { error } = await sb.auth.signInWithPassword({ email: $('#email').value, password: $('#pass').value });
  if (error) $('#loginErr').textContent = 'Check your email and password, then try again.'; else boot();
};
$('#logout2').onclick = () => $('#logout').click();
$('#demoHQ').onclick = () => { sb = mockClient('admin'); boot(); };
$('#demoTR').onclick = () => { sb = mockClient('transporter'); boot(); };
$('#logout').onclick = async () => { await sb.auth.signOut(); location.reload(); };

async function boot() {
  const { data: { user } } = await sb.auth.getUser(); if (!user) return;
  const { data: p, error: pe } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (!p) { $('#loginErr').textContent = pe ? 'Could not load your profile: ' + pe.message : 'Your account has no role yet. Ask HQ to set it up.'; return; }
  me = p; $('#login').hidden = true; $('#app').hidden = false;
  $('#who').textContent = `${p.name || user.email} · ${p.role === 'admin' ? 'HQ' : 'Transporter'}${sb.isDemo ? ' · DEMO' : ''}`;
  const nav = p.role === 'admin' ? [['dash','Dashboard',''],['inv','All invoices',''],['inv','POD review','pod'],['journey','WhatsApp journey',''],['mas','Masters','']] : [['tdash','Dashboard',''],['inv','New requests','await'],['inv','All deliveries','']];
  $('#nav').innerHTML = nav.map(n=>`<button data-t="${n[0]}" data-p="${n[2]}">${n[1]}</button>`).join('');
  $('#nav').onclick = e => e.target.dataset.t && go(e.target.dataset.t, e.target.dataset.p);
  $('#view').onclick = e => { const el = e.target.closest('[data-drill]'); if (el) drill(el.dataset.drill, {t:el.dataset.t, d:el.dataset.d}); };
  await load(); go(nav[0][0], nav[0][2]);
  if (p.role === 'admin') initAlerts();
}
async function load() {
  const [i,d,t] = await Promise.all([sb.from('invoices').select('*').order('invoice_date',{ascending:false}), sb.from('dealers').select('*').order('name'), sb.from('transporters').select('*').order('name')]);
  invoices = i.data||[]; dealers = d.data||[]; transporters = t.data||[];
  if (me && me.role==='admin') { const st = await sb.from('app_settings').select('*'); settings = {}; (st.data||[]).forEach(x=>settings[x.key]=x.value||''); settings.__missing = !!st.error; }
}
function go(t) {
  tab = t; document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('on',b.dataset.t===t));
  $('#actions').innerHTML = ''; ({dash,inv,pod,mas})[t]();
}
async function refresh() { await load(); go(tab); }

/* ---------- Helpers, filters ---------- */
const inr = n => '₹'+Number(n||0).toLocaleString('en-IN');
const dayDiff = (a,b) => Math.round((new Date(b+'T00:00')-new Date(a+'T00:00'))/864e5);
const late = i => overdue(i) ? dayDiff(due(i), today()) : 0;
const open_ = i => !['delivered','closed'].includes(i.status);
const dCity = id => dealers.find(d=>d.id===id)?.city || '';
const F = {
  '':{l:'All invoices',f:()=>true}, assign:{l:'Needs assignment',f:i=>i.status==='imported'}, await:{l:'Awaiting acceptance',f:i=>i.status==='assigned'},
  trej:{l:'Rejected by transporter',f:i=>i.status==='rejected'}, silent:{l:'No-reply alerts',f:i=>i.escalated&&open_(i)},
  progress:{l:'In progress',f:i=>['accepted','dispatched','in_transit'].includes(i.status)&&!overdue(i)}, overdue:{l:'Overdue',f:overdue},
  late1:{l:'Overdue 1–2 days',f:i=>overdue(i)&&late(i)<=2}, late3:{l:'Overdue 3–5 days',f:i=>overdue(i)&&late(i)>=3&&late(i)<=5}, late6:{l:'Overdue 6+ days',f:i=>overdue(i)&&late(i)>=6},
  delayed:{l:'Delay reported',f:i=>i.delay_reason&&open_(i)}, pod:{l:'POD to review',f:i=>i.pod_status==='pending'},
  rejected:{l:'POD rejected',f:i=>i.pod_status==='rejected'&&i.status!=='closed'}, closed:{l:'Closed',f:i=>i.status==='closed'}
};
function stat(l) {
  const dn = l.filter(i=>['delivered','closed'].includes(i.status)&&i.delivery_date), ot = dn.filter(i=>i.delivery_date<=due(i)).length;
  const days = dn.map(i=>dayDiff(i.invoice_date,i.delivery_date)).filter(x=>x>=0);
  return {total:l.length, done:l.filter(i=>!open_(i)).length, ontime:dn.length?Math.round(ot/dn.length*100):null, avg:days.length?(days.reduce((a,b)=>a+b,0)/days.length).toFixed(1):null,
    overdue:l.filter(overdue).length, progress:l.filter(F.progress.f).length, value:l.filter(open_).reduce((s,i)=>s+(+i.amount||0),0), delivered:l.filter(i=>!open_(i)).reduce((s,i)=>s+(+i.amount||0),0)};
}
const kpi = (label,n,color,key) => `<button class="kpi" data-drill="${key}" style="--c:${color}"><b>${n}</b><span>${label}</span><small>View list →</small></button>`;
const ins = (label,val,sub) => `<div class="ins"><span>${label}</span><b>${val}</b><small>${sub||''}</small></div>`;
const pc = v => v==null ? '—' : v+'%';
function drill(s,o={}) { filter = {q:'',s:s||'',t:o.t||'',d:o.d||''}; go('inv'); }
function go(t,p) {
  if (p!==undefined) filter = {q:'',s:p,t:'',d:''};
  tab = t; const bs = [...document.querySelectorAll('#nav button')];
  const m = bs.find(b=>b.dataset.t===t&&(t!=='inv'||b.dataset.p===filter.s)) || bs.find(b=>b.dataset.t===t); bs.forEach(b=>b.classList.toggle('on',b===m));
  $('#actions').innerHTML = ''; ({dash,tdash,inv,mas,journey})[t]();
}
async function refresh() { await load(); go(tab); }
function bindRows() { document.querySelectorAll('tr.row').forEach(r=>r.onclick=()=>openInvoice(r.dataset.id)); }
function table(list) {
  if (!list.length) return '<p class="muted">Nothing here yet.</p>';
  return `<table><tr><th>Invoice</th><th>Dealer</th><th class="hm">Transporter</th><th>Due</th><th>Status</th></tr>${list.map(i=>`<tr class="row" data-id="${i.id}"><td><b>${esc(i.invoice_no)}</b></td><td>${esc(dName(i.dealer_id))}</td><td class="hm">${esc(tName(i.transporter_id))}</td><td>${fmt(due(i))}${late(i)?`<br><small style="color:var(--red)">${late(i)}d late</small>`:''}</td><td>${pill(i)}</td></tr>`).join('')}</table>`;
}
async function feed() {
  const t0 = tab, {data} = await sb.from('activity_log').select('*').order('created_at',{ascending:false}).limit(10);
  if (tab!==t0 || !$('#feed')) return;
  $('#feed').innerHTML = `<h3>Recent activity</h3>${(data||[]).length?`<table>${data.map(l=>{const i=invoices.find(x=>x.id===l.invoice_id);return `<tr class="row" data-id="${l.invoice_id}"><td><b>${esc(i?.invoice_no||'')}</b></td><td>${esc(l.action)}</td><td>${esc(l.actor)}</td><td class="muted">${new Date(l.created_at).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'})}</td></tr>`}).join('')}</table>`:'<p class="muted">No activity yet.</p>'}`; bindRows();
}

/* ---------- Charts + snapshot ---------- */
const hbars = rows => !rows.length ? '<p class="muted">No data yet.</p>' : (mx => `<div class="hb">${rows.map(r=>`<div class="hr" ${r.key!==undefined?`data-drill="${r.key}"`:''} ${r.t?`data-t="${r.t}"`:''} ${r.d?`data-d="${r.d}"`:''}><span class="hl">${esc(r.label)}</span><div class="ht"><i style="width:${r.n?Math.max(3,r.n/mx*100):0}%;background:${r.c}"></i></div><b>${r.n}</b></div>`).join('')}</div>`)(Math.max(1,...rows.map(r=>r.n)));
const stack = rows => !rows.length ? '<p class="muted">Assign invoices to see workload.</p>' : (mx => `<div class="hb">${rows.map(r=>`<div class="hr" data-drill="" data-t="${r.id}"><span class="hl">${esc(r.label)}</span><div class="ht">${[[r.d,'var(--green)'],[r.a,'var(--teal)'],[r.o,'var(--red)']].map(([n,c])=>n?`<i style="width:${n/mx*100}%;background:${c}"></i>`:'').join('')}</div><b>${r.p}</b></div>`).join('')}</div><div class="legend"><span><i style="background:var(--green)"></i>Delivered</span><span><i style="background:var(--teal)"></i>Active</span><span><i style="background:var(--red)"></i>Overdue</span><span>Right: on-time %</span></div>`)(Math.max(1,...rows.map(r=>r.d+r.a+r.o)));
const cols = (labels, vals, color) => { const mx = Math.max(1,...vals); return `<div class="cols">${vals.map((v,k)=>`<div class="col"><b>${v}</b><i style="height:${Math.max(3,Math.round(v/mx*110))}px;background:${color}"></i><span>${labels[k]}</span></div>`).join('')}</div>`; };
function monthSeries(l) { const ms=[...Array(6)].map((_,k)=>{const d=new Date();d.setMonth(d.getMonth()-5+k,1);return d.toISOString().slice(0,7)}); return {labels:ms.map(m=>new Date(m+'-01').toLocaleString('en-IN',{month:'short'})), vals:ms.map(m=>l.filter(i=>!open_(i)&&(i.delivery_date||'').startsWith(m)).length)}; }
const snapHead = sub => `<div class="snaphead"><div><h3>Delivery snapshot</h3><span>${new Date().toLocaleDateString('en-IN',{day:'2-digit',month:'long',year:'numeric'})} · ${esc(sub)}${sb.isDemo?' · Demo data':''}</span></div><div class="brand" style="color:#fff"><span class="mark"></span>DMS</div></div>`;
const ageing = c => hbars([{label:'1–2 days late',n:c('late1'),c:'#f0a35e',key:'late1'},{label:'3–5 days late',n:c('late3'),c:'#e4693f',key:'late3'},{label:'6+ days late',n:c('late6'),c:'var(--red)',key:'late6'},{label:'Delay reported',n:c('delayed'),c:'var(--amber)',key:'delayed'}]);
async function snap() {
  const el = $('#snap'); if (!el) return; toast('Preparing snapshot…');
  try {
    const cv = await html2canvas(el, {scale:2, backgroundColor:'#f2f4f6', useCORS:true, onclone:d=>d.querySelector('#snap').classList.add('snapping')});
    const blob = await new Promise(r=>cv.toBlob(r,'image/png')), name = `dms-snapshot-${today()}.png`, url = URL.createObjectURL(blob), file = new File([blob], name, {type:'image/png'});
    const canShare = !!(navigator.canShare && navigator.canShare({files:[file]})), m = document.createElement('div'); m.className = 'drawer center';
    m.innerHTML = `<div class="modal"><img src="${url}" alt="Dashboard snapshot"><div class="mbtns"><button class="btn primary" id="snDl">Download PNG</button>${canShare?'<button class="btn" id="snSh">Share</button>':''}<button class="btn" id="snX">Close</button></div></div>`;
    document.body.appendChild(m); const close = () => { m.remove(); URL.revokeObjectURL(url); };
    $('#snDl').onclick = () => { const a = document.createElement('a'); a.href = url; a.download = name; a.click(); toast('Snapshot downloaded'); };
    if (canShare) $('#snSh').onclick = async () => { try { await navigator.share({files:[file], title:'DMS delivery snapshot'}); } catch (e) {} };
    $('#snX').onclick = close; m.onclick = e => { if (e.target===m) close(); };
  } catch (e) { toast('Could not create the snapshot.'); }
}

/* ---------- HQ dashboard ---------- */
function dash() {
  $('#title').textContent = 'Delivery overview'; $('#actions').innerHTML = '<button class="btn primary" id="snapBtn">Share snapshot</button>'; $('#snapBtn').onclick = snap;
  const c = k => invoices.filter(F[k].f).length, S = stat(invoices), mo = today().slice(0,7), thisMonth = invoices.filter(i=>i.delivery_date&&i.delivery_date.startsWith(mo)).length, M = monthSeries(invoices);
  const perf = transporters.map(t=>{const l=invoices.filter(i=>i.transporter_id===t.id), s=stat(l);return {id:t.id,label:t.name,d:s.done,a:l.filter(open_).length-s.overdue,o:s.overdue,p:pc(s.ontime)}}).filter(p=>p.d+p.a+p.o).sort((a,b)=>(b.d+b.a+b.o)-(a.d+a.a+a.o)).slice(0,8);
  const st = {}; invoices.filter(open_).forEach(i=>{const s=dealers.find(d=>d.id===i.dealer_id)?.state||'Unknown'; st[s]=(st[s]||0)+1;});
  $('#view').innerHTML = `<div class="snap" id="snap">${snapHead('HQ overview')}
  <div class="kpis">${kpi('Needs assignment',c('assign'),'var(--blue)','assign')}${kpi('Awaiting acceptance',c('await'),'#7a5cd6','await')}${kpi('Rejected by transporter',c('trej'),'var(--red)','trej')}${kpi('In progress',c('progress'),'var(--teal)','progress')}${kpi('Overdue',c('overdue'),'var(--red)','overdue')}${kpi('No-reply alerts',c('silent'),'#c0392b','silent')}${kpi('POD to review',c('pod'),'var(--amber)','pod')}${kpi('Closed',c('closed'),'var(--green)','closed')}</div>
  <div class="kpis">${ins('On-time delivery',pc(S.ontime),'of delivered invoices')}${ins('Avg delivery time',S.avg==null?'—':S.avg+' days','invoice to delivery')}${ins('Value in transit',inr(S.value),'open invoices')}${ins('Delivered this month',thisMonth,'invoices')}</div>
  <div class="charts"><div class="panel"><h3>Transporter workload</h3>${stack(perf)}</div><div class="panel"><h3>Deliveries per month</h3>${cols(M.labels,M.vals,'var(--teal)')}</div>
  <div class="panel"><h3>Overdue ageing</h3>${ageing(c)}</div><div class="panel"><h3>Open invoices by state</h3>${hbars(Object.entries(st).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([s,n])=>({label:s,n,c:'var(--blue)'})))}</div></div></div>
  ${hqContactPanel()}
  <div class="panel" style="margin-top:18px"><h3>Needs attention</h3>${table(invoices.filter(i=>overdue(i)||i.pod_status==='pending'||i.status==='rejected'||(i.escalated&&open_(i))).sort((a,b)=>late(b)-late(a)).slice(0,10))}<p><button class="link" data-drill="overdue">View all overdue →</button></p></div>
  <div class="panel" id="feed"><h3>Recent activity</h3><p class="muted">Loading…</p></div>`;
  bindRows(); feed(); bindHqContact();
}

/* ---------- Transporter dashboard ---------- */
function tdash() {
  $('#title').textContent = `Welcome, ${me.name||'transporter'}`; $('#actions').innerHTML = '<button class="btn primary" id="snapBtn">Share snapshot</button>'; $('#snapBtn').onclick = snap;
  const c = k => invoices.filter(F[k].f).length, S = stat(invoices), M = monthSeries(invoices);
  const next = i => i.pod_status==='rejected'&&i.status!=='closed' ? 'Re-upload POD' : ({assigned:'Accept invoice',accepted:'Add LR and dispatch',dispatched:'Mark in transit',in_transit:'Update status or deliver'})[i.status];
  const act = invoices.filter(open_).sort((a,b)=>(due(a)||'')>(due(b)||'')?1:-1);
  const dn = invoices.filter(i=>!open_(i)&&i.delivery_date), ot = dn.filter(i=>i.delivery_date<=due(i)).length;
  const byD = {}; invoices.forEach(i=>byD[i.dealer_id]=(byD[i.dealer_id]||0)+1);
  $('#view').innerHTML = `<div class="snap" id="snap">${snapHead(me.name||'Transporter')}
  <div class="kpis">${kpi('New requests',c('await'),'#7a5cd6','await')}${kpi('In progress',c('progress'),'var(--teal)','progress')}${kpi('Overdue',c('overdue'),'var(--red)','overdue')}${kpi('POD with HQ',c('pod'),'var(--amber)','pod')}${kpi('POD rejected',c('rejected'),'var(--red)','rejected')}${kpi('Completed',c('closed'),'var(--green)','closed')}</div>
  <div class="kpis">${ins('On-time delivery',pc(S.ontime),'of your deliveries')}${ins('Avg delivery time',S.avg==null?'—':S.avg+' days','invoice to delivery')}${ins('Total handled',S.total,'invoices')}${ins('Value delivered',inr(S.delivered),'completed')}</div>
  <div class="charts"><div class="panel"><h3>Deliveries per month</h3>${cols(M.labels,M.vals,'var(--teal)')}</div><div class="panel"><h3>On time vs late</h3>${hbars([{label:'On time',n:ot,c:'var(--green)'},{label:'Late',n:dn.length-ot,c:'var(--red)'}])}<h3 style="margin-top:20px">Overdue ageing</h3>${ageing(c)}</div>
  <div class="panel" style="grid-column:1/-1"><h3>Shipments by dealer</h3>${hbars(Object.entries(byD).sort((a,b)=>b[1]-a[1]).slice(0,6).map(([id,n])=>({label:dName(id),n,c:'var(--teal)',key:'',d:id})))}</div></div></div>
  <div class="panel" style="margin-top:18px"><h3>Needs your action</h3>${act.length?`<table><tr><th>Invoice</th><th>Dealer</th><th>Due</th><th>Next step</th><th class="hm">Status</th></tr>${act.slice(0,10).map(i=>`<tr class="row" data-id="${i.id}"><td><b>${esc(i.invoice_no)}</b></td><td>${esc(dName(i.dealer_id))}</td><td>${fmt(due(i))}${late(i)?`<br><small style="color:var(--red)">${late(i)}d late</small>`:''}</td><td><b>${next(i)||''}</b></td><td class="hm">${pill(i)}</td></tr>`).join('')}</table>`:'<p class="muted">You are all caught up.</p>'}</div>
  <div class="panel" id="feed"><h3>Recent activity</h3><p class="muted">Loading…</p></div>`;
  bindRows(); feed();
}

/* ---------- Invoice list (drill-down) ---------- */
function inv() {
  const admin = me.role==='admin', P = F[filter.s]||F[''];
  $('#title').textContent = filter.s==='' ? (admin?'All invoices':'My deliveries') : (filter.s==='await'&&!admin ? 'New requests' : P.l);
  $('#actions').innerHTML = `${admin?`<label class="btn primary">Upload invoice PDF<input type="file" accept=".pdf" hidden id="impPdf"></label><label class="btn">Import CSV<input type="file" accept=".csv" hidden id="impInv"></label>`:''}<button class="btn" id="exp">Export CSV</button>`;
  const full = l => !l.length ? '<p class="muted">Nothing here yet.</p>' : `<table><tr><th>Invoice</th><th>Dealer</th><th class="hm">Units</th><th class="hm">Amount</th>${admin?'<th class="hm">Transporter</th>':''}<th class="hm">LR</th><th>Due</th><th>Status</th></tr>${l.map(i=>`<tr class="row" data-id="${i.id}"><td><b>${esc(i.invoice_no)}</b><br><small class="muted">${fmt(i.invoice_date)}</small></td><td>${esc(dName(i.dealer_id))}<br><small class="muted">${esc(dCity(i.dealer_id))}</small></td><td class="hm">${i.units??'—'}</td><td class="hm">${inr(i.amount)}</td>${admin?`<td class="hm">${esc(tName(i.transporter_id))}</td>`:''}<td class="hm">${esc(i.lr_no||'—')}</td><td>${fmt(due(i))}${late(i)?`<br><small style="color:var(--red)">${late(i)}d late</small>`:''}</td><td>${pill(i)}</td></tr>`).join('')}</table>`;
  $('#view').innerHTML = `<div class="panel"><div class="tools"><button class="link" id="back">← Dashboard</button><input id="q" placeholder="Search invoice or dealer" value="${esc(filter.q)}"><select id="fs">${Object.entries(F).map(([k,v])=>`<option value="${k}">${k===''?'All statuses':v.l}</option>`).join('')}</select>${filter.t?`<span class="chip">Transporter: ${esc(tName(filter.t))} <button class="link" data-clear="t">✕</button></span>`:''}${filter.d?`<span class="chip">Dealer: ${esc(dName(filter.d))} <button class="link" data-clear="d">✕</button></span>`:''}</div><p class="muted" id="sum"></p><div id="tbl"></div></div>`;
  $('#fs').value = filter.s; let cur = [];
  const draw = () => { filter.q=$('#q').value; filter.s=$('#fs').value; const q=filter.q.toLowerCase(), f=(F[filter.s]||F['']).f;
    cur = invoices.filter(i=>f(i)&&(!filter.t||i.transporter_id===filter.t)&&(!filter.d||i.dealer_id===filter.d)&&(!q||i.invoice_no.toLowerCase().includes(q)||dName(i.dealer_id).toLowerCase().includes(q)));
    $('#sum').textContent = `${cur.length} invoices · ${inr(cur.reduce((s,i)=>s+(+i.amount||0),0))}`; $('#tbl').innerHTML = full(cur); bindRows(); };
  $('#q').oninput = draw; $('#fs').onchange = () => { $('#title').textContent = $('#fs').value===''?(admin?'All invoices':'My deliveries'):F[$('#fs').value].l; draw(); }; draw();
  $('#back').onclick = () => go(admin?'dash':'tdash');
  document.querySelectorAll('[data-clear]').forEach(b=>b.onclick=()=>{filter[b.dataset.clear]='';inv();});
  $('#exp').onclick = () => { const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"', h=['invoice_no','invoice_date','dealer','units','amount','transporter','lr_no','expected_date','revised_date','delivery_date','status'];
    const csv=[h.join(','),...cur.map(i=>[i.invoice_no,i.invoice_date,dName(i.dealer_id),i.units,i.amount,tName(i.transporter_id),i.lr_no,i.expected_date,i.revised_date,i.delivery_date,i.status].map(q).join(','))].join('\n');
    const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'})); a.download='dms-invoices.csv'; a.click(); };
  if (admin) { $('#impInv').onchange = importInvoices; $('#impPdf').onchange = importPdf; }
}

/* ---------- Invoice drawer ---------- */
async function openInvoice(id) {
  const i = invoices.find(x=>x.id===id), admin = me.role==='admin';
  const { data: log } = await sb.from('activity_log').select('*').eq('invoice_id',id).order('created_at',{ascending:false});
  const { data: msgs } = admin ? await sb.from('messages').select('*').eq('invoice_id',id).order('created_at',{ascending:true}) : {data:[]};
  const idx = STEPS.findIndex(s=>s[0]===i.status), late = overdue(i);
  const link = async (path,label) => path ? `<button class="link" type="button" onclick="openDoc('${esc(path)}','${esc(label)}')">${esc(label)}</button>` : '—';
  let act = '';
  if (admin && i.status==='rejected') act += `<p class="warn"><b>Rejected by ${esc(tName(i.transporter_id))}</b>${i.reject_reason?': '+esc(i.reject_reason):''}. Choose another transporter below; they will get the WhatsApp request straight away.</p>`;
  if (admin && i.escalated && open_(i)) act += `<p class="warn"><b>No-reply alert.</b> ${esc(i.escalation_note||'The transporter did not answer the reminder.')} Call them, then <button class="link" onclick="clearAlert('${id}')">mark as handled</button>.</p>`;
  if (admin && i.wa_queued && i.status==='assigned') act += `<p class="warn"><b>WhatsApp queued.</b> ${esc(tName(i.transporter_id))} is still answering another load, so this request goes out automatically once they accept it with an LR or reject it. <button class="link" onclick="sendNow('${id}')">Send now</button></p>`;
  if (admin && ['assigned','accepted','dispatched','in_transit'].includes(i.status)) act += hqUpdateHtml(i);
  if (admin && ['imported','assigned','rejected'].includes(i.status)) act += `<div class="form"><h4>${i.status==='rejected'?'Reassign':'Assign'} transporter</h4>${i.suggested_transporter_id?`<span class="muted">Dealer\'s usual transporter: ${esc(tName(i.suggested_transporter_id))}</span>`:''}<select id="aT"><option value="">Select transporter</option>${transporters.map(t=>`<option value="${t.id}" ${t.id===i.transporter_id?'selected':''}>${esc(t.name)}</option>`).join('')}</select><button class="btn primary" onclick="assign('${id}')">Assign and send on WhatsApp</button></div>`;
  if (admin && i.pod_status==='pending') act += `<div class="form"><h4>Review proof of delivery</h4><input id="pN" placeholder="Note (required if rejecting)"><div style="display:flex;gap:8px"><button class="btn primary" onclick="podDecide('${id}',true)">Approve and close</button><button class="btn danger" onclick="podDecide('${id}',false)">Reject</button></div></div>`;
  if (!admin) {
    if (i.status==='assigned') act += `<div class="form"><h4>Review invoice</h4><textarea id="disc" placeholder="Report a discrepancy in goods received (optional)"></textarea><button class="btn primary" onclick="step('${id}',{status:'accepted',discrepancy:$('#disc').value||null},'Accepted invoice')">Accept invoice</button></div>`;
    if (i.status==='accepted') act += `<div class="form"><h4>Add LR and dispatch</h4><input id="lr" placeholder="LR number"><input id="lrf" type="file"><button class="btn primary" onclick="dispatch('${id}')">Save LR and dispatch</button></div>`;
    if (i.status==='dispatched') act += `<div class="form"><button class="btn primary" onclick="step('${id}',{status:'in_transit'},'Marked in transit')">Mark in transit</button></div>`;
    if (['dispatched','in_transit'].includes(i.status)) act += `<div class="form"><h4>Report a delay</h4><input id="dr" placeholder="Reason"><input id="dd" type="date" min="${today()}"><button class="btn" onclick="delay('${id}')">Submit delay</button></div><div class="form"><h4>Mark delivered</h4><input id="pf" type="file" accept="image/*,.pdf"><button class="btn primary" onclick="deliver('${id}')">Upload stamped POD</button></div>`;
  }
  $('#drawerBody').innerHTML = `<h3 style="font-size:26px">${esc(i.invoice_no)}</h3><p class="muted">${esc(dName(i.dealer_id))} · ₹${Number(i.amount||0).toLocaleString('en-IN')}</p>
  <div class="routebar"><div class="route">${STEPS.map((s,n)=>`<div class="stop ${n<=idx?'done':''} ${n===idx?'now':''} ${late?'late':''}"><i></i>${s[1]}</div>`).join('')}</div><button class="btn refresh" type="button" title="Reload this invoice" onclick="reloadInvoice('${id}', this)">↻ Refresh</button></div>
  <div class="grid2"><div><span>Invoice date</span>${fmt(i.invoice_date)}</div><div><span>Expected delivery</span>${fmt(i.expected_date)}</div><div><span>Revised date</span>${fmt(i.revised_date)}</div><div><span>Transporter</span>${esc(tName(i.transporter_id))}</div><div><span>LR number</span>${esc(i.lr_no||'—')}</div><div><span>LR document</span>${await link(i.lr_url,'Open LR')}</div><div><span>POD</span>${await link(i.pod_url,'Open POD')} ${i.pod_status!=='none'?`(${i.pod_status})`:''}</div><div><span>Status</span>${pill(i)}</div>${i.invoice_pdf?`<div><span>Invoice PDF</span>${await link(i.invoice_pdf,'Open invoice')}</div>`:''}</div>
  ${itemsHtml(i)}${i.delay_reason?`<p><b>Delay:</b> ${esc(i.delay_reason)}</p>`:''}${i.discrepancy?`<p><b>Discrepancy:</b> ${esc(i.discrepancy)}</p>`:''}${i.pod_note?`<p><b>POD note:</b> ${esc(i.pod_note)}</p>`:''}${act}${admin?chatHtml(msgs):''}${admin&&sb.isDemo?simHtml(i):''}
  <h4>Activity</h4><div class="log">${(log||[]).map(l=>`<div><b>${esc(l.action)}</b> · ${esc(l.actor)}<br>${new Date(l.created_at).toLocaleString('en-IN')}${l.note?'<br>'+esc(l.note):''}</div>`).join('')||'No activity yet.'}</div>`;
  $('#drawer').hidden = false;
}
/* ---------- WhatsApp: chat view, HQ notify, demo simulator ---------- */
const hhmm = t => new Date(t).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
function chatHtml(list) {
  const T = JourneyCore.TEMPLATES;
  return `<h4>WhatsApp conversation</h4><div class="chat">${(list||[]).length ? list.map(m=>`<div class="bub ${m.direction}"><small>${m.direction==='out'?'DMS ('+esc(m.kind)+' '+esc(T[m.kind]?.name||'')+')':'Transporter'} · ${hhmm(m.created_at)}</small><div>${esc(m.body).replace(/\n/g,'<br>')}${m.media_url?'<br><span class="att">📎 attachment</span>':''}</div></div>`).join('') : '<p class="muted">No WhatsApp messages yet. They appear here once the invoice is assigned.</p>'}</div>`;
}
/* HQ asks the backend to message the transporter (api/notify.js). In demo mode it is simulated here. */
async function notify(id, kind, note) {
  const i = invoices.find(x=>x.id===id);
  if (sb.isDemo) {
    const t = transporters.find(x=>x.id===i.transporter_id), r = JourneyCore.applyHQ({...i, dealer:dName(i.dealer_id), city:dCity(i.dealer_id)}, kind==='send_now'?'assigned':kind, {note});
    if (kind==='send_now') await sb.from('invoices').update({wa_queued:false}).eq('id',id);
    await sb.from('messages').insert(r.messages.map(m=>({invoice_id:id, direction:m.direction, kind:m.kind, body:m.body})));
    return {ok:true, sent:true, demo:true};
  }
  try {
    const { data:{ session } } = await sb.auth.getSession();
    const r = await fetch(API_BASE+'/api/notify', {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+session.access_token}, body:JSON.stringify({invoice_id:id, kind, note})});
    const j = await r.json().catch(()=>({})); return r.ok ? j : {ok:false, error:j.error||('HTTP '+r.status)};
  } catch (e) { return {ok:false, error:e.message}; }
}
async function clearAlert(id) { await sb.from('invoices').update({escalated:false,escalation_note:null}).eq('id',id); await sb.from('activity_log').insert({invoice_id:id,actor:me.name||'HQ',action:'Alert handled by HQ'}); toast('Alert cleared'); closeDrawer(); refresh(); if (typeof loadAlerts==='function') loadAlerts(); }

/* Demo simulator: plays the transporter's WhatsApp. It sends the SAME events the Zenter workflow sends to /api/journey,
   through the same journey-core code, so the demo shows the real behaviour. */
async function simEvent(id, event, data) {
  const i = invoices.find(x=>x.id===id), r = JourneyCore.applyEvent({...i, dealer:dName(i.dealer_id), city:dCity(i.dealer_id)}, event, data, 'WhatsApp · '+tName(i.transporter_id));
  if (!r.ok) return toast(r.error);
  if (Object.keys(r.patch).length) await sb.from('invoices').update(r.patch).eq('id',id);
  for (const l of r.log) await sb.from('activity_log').insert({invoice_id:id,actor:l.actor,action:l.action,note:l.note||null});
  if (r.messages.length) await sb.from('messages').insert(r.messages.map(m=>({invoice_id:id,direction:m.direction,kind:m.kind,body:m.body,media_url:m.media_url||null})));
  toast('Transporter replied on WhatsApp'); await load(); openInvoice(id); if (['dash','journey','inv'].includes(tab)) go(tab);
}
async function simStatusCheck(id) {
  const i = invoices.find(x=>x.id===id), m = JourneyCore.render('T3',{...i, dealer:dName(i.dealer_id), city:dCity(i.dealer_id)});
  await sb.from('messages').insert({invoice_id:id,direction:'out',kind:'T3',body:m.body}); toast('12 hours passed: status check sent'); await load(); openInvoice(id);
}
const simv = id => $('#'+id)?.value || '';
function simHtml(i) {
  const s = i.status, b = (label,fn,cls='') => `<button class="btn sm ${cls}" onclick="${fn}">${label}</button>`; let h = '';
  if (s==='assigned') h = `<p>HQ's message arrived. The transporter taps a button:</p><div class="row2">${b('Accept',`simEvent('${i.id}','accepted')`,'primary')}${b('Reject',`simEvent('${i.id}','rejected',{reason:simv('sRj')})`,'danger')}</div><input id="sRj" placeholder="Reject reason (optional)">`;
  else if (s==='accepted') h = `<p>Transporter dispatches and replies with the LR:</p><input id="sLr" placeholder="LR number, e.g. LR52871"><div class="row2">${b('Send LR + photo',`simEvent('${i.id}','lr',{lr_no:simv('sLr'),media_url:'lr/demo.pdf'})`,'primary')}</div>`;
  else if (['dispatched','in_transit'].includes(s)) h = `<p>${b('Fast-forward 12h (status check)',`simStatusCheck('${i.id}')`)} then the transporter taps:</p><div class="row2">${b('In transit',`simEvent('${i.id}','in_transit')`)}${b('Delivered + POD',`simEvent('${i.id}','pod',{media_url:'pod/demo.pdf',excel_url:'pod/demo.xlsx'})`,'primary')}</div><input id="sDr" placeholder="Delay reason (Delayed button)"><input id="sDd" type="date" min="${today()}"><div class="row2">${b('Delayed + reason',`simEvent('${i.id}','delay',{reason:simv('sDr'),revised_date:simv('sDd')||undefined})`)}</div>`;
  else if (s==='delivered') h = `<p>POD is with HQ. Approve or reject above to see the transporter's WhatsApp.</p>`;
  else if (s==='rejected') h = `<p>Transporter rejected. Reassign above and the new transporter gets the request.</p>`;
  else h = `<p class="muted">Journey complete.</p>`;
  if (OPEN_S.includes(s)) h += `<div class="row2">${b('Simulate: no reply after reminder',`simEvent('${i.id}','no_reply',{step:'${s}'})`,'danger')}</div>`;
  return `<div class="phone"><h4>📱 Demo: transporter's WhatsApp</h4><small class="muted">Presenting only. In production the transporter replies on their own phone and Zenter calls the same API.</small>${h}</div>`;
}
const OPEN_S = ['assigned','accepted','dispatched','in_transit','delivered'];
function closeDrawer() { $('#drawer').hidden = true; }
$('#drawer').onclick = e => { if (e.target.id==='drawer') closeDrawer(); };   // never return false here: it would cancel every click inside the drawer

async function step(id, patch, action, note) {
  const { error } = await sb.from('invoices').update(patch).eq('id',id);
  if (error) return toast('Could not save: '+error.message);
  await sb.from('activity_log').insert({invoice_id:id, actor:me.name||me.role, action, note:note||null});
  toast('Saved'); closeDrawer(); refresh(); return true;
}
/* Assign = save, then ask the backend to WhatsApp the transporter (this starts the Zenter workflow). */
async function assign(id) {
  const t = $('#aT').value; if (!t) return toast('Select a transporter first.');
  const { error } = await sb.from('invoices').update({transporter_id:t,status:'assigned',reject_reason:null,escalated:false,escalation_note:null}).eq('id',id);
  if (error) return toast('Could not save: '+error.message);
  await sb.from('activity_log').insert({invoice_id:id, actor:me.name||'HQ', action:'Assigned to '+tName(t)});
  const inv = invoices.find(x=>x.id===id); if (inv) inv.transporter_id = t;
  const r = await notify(id,'assigned');
  toast(r.ok ? (r.queued ? 'Assigned. WhatsApp queued until '+tName(t)+' answers '+(r.waiting_for||[]).join(', ') : r.sent ? 'Assigned. WhatsApp request sent to '+tName(t) : 'Assigned, but WhatsApp was not sent: '+((r.zenter&&(r.zenter.detail||r.zenter.reason))||'Zenter is not connected yet')) : 'Assigned, but WhatsApp failed: '+r.error);
  closeDrawer(); refresh();
}
const delay = id => { const r=$('#dr').value,d=$('#dd').value; if(!r||!d) return toast('Add a reason and a revised date.'); step(id,{delay_reason:r,revised_date:d},'Delay reported',`${r} · new date ${d}`); };
async function upload(file, id, kind) { const path=`${kind}/${id}-${Date.now()}-${file.name.replace(/[^\w.]/g,'_')}`; const {error}=await sb.storage.from('docs').upload(path,file); if(error){toast('Upload failed: '+error.message);return null;} return path; }
async function dispatch(id) { const lr=$('#lr').value, f=$('#lrf').files[0]; if(!lr) return toast('Enter the LR number.'); const p = f ? await upload(f,id,'lr') : null; step(id,{lr_no:lr,lr_url:p,status:'dispatched'},'LR updated and dispatched',lr); }
async function deliver(id) { const f=$('#pf').files[0]; if(!f) return toast('Choose the stamped POD file.'); const p=await upload(f,id,'pod'); if(p) step(id,{status:'delivered',pod_url:p,pod_status:'pending',pod_note:null},'Delivered, POD uploaded'); }
async function podDecide(id, ok) {
  const n=$('#pN').value; if(!ok&&!n) return toast('Add a note explaining the rejection.');
  const done = await step(id, ok?{status:'closed',pod_status:'approved',pod_note:n||null}:{status:'in_transit',pod_status:'rejected',pod_note:n}, ok?'POD approved, invoice closed':'POD rejected', n);
  if (done) { const r = await notify(id, ok?'pod_approved':'pod_rejected', n); if (!r.ok) toast('Saved, but the WhatsApp message failed: '+r.error); }
}

/* ---------- Masters + CSV import ---------- */
function parseCSV(t) { const rows=[]; let r=[],c='',q=false; for(let k=0;k<t.length;k++){const ch=t[k]; if(q){ if(ch==='"'&&t[k+1]==='"'){c+='"';k++;} else if(ch==='"') q=false; else c+=ch; } else if(ch==='"') q=true; else if(ch===','){r.push(c);c='';} else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&t[k+1]==='\n')k++; r.push(c);c=''; if(r.some(x=>x.trim()))rows.push(r); r=[]; } else c+=ch; } if(c||r.length){r.push(c);rows.push(r);} const h=rows.shift().map(x=>x.trim().toLowerCase()); return rows.map(r=>Object.fromEntries(h.map((k,n)=>[k,(r[n]||'').trim()]))); }
const readCSV = async e => { const f=e.target.files[0]; e.target.value=''; return f ? parseCSV(await f.text()) : null; };
const nd = x => x ? x : null;
function toInvoice(r) {
  const key = s => (s||'').toUpperCase().replace(/\s+/g,'');
  const d = dealers.find(x => (r.dealer_code && x.code===r.dealer_code) || (r.dealer_name && key(x.name)===key(r.dealer_name)));
  if (!d || !r.invoice_no || !r.invoice_date) return null;
  const exp = new Date(r.invoice_date+'T00:00'); exp.setDate(exp.getDate()+(d.transit_days||3));
  const tr = transporters.find(t => key(t.name)===key(r.transporter));
  const st = r.status==='delivered' ? 'closed' : r.status==='in_transit' ? 'in_transit' : (tr ? 'assigned' : 'imported');
  return {invoice_no:r.invoice_no, invoice_date:r.invoice_date, amount:+r.amount||null, units:+r.units||null, dealer_id:d.id,
    expected_date:nd(r.expected_date)||exp.toISOString().slice(0,10), suggested_transporter_id:d.default_transporter_id,
    transporter_id:tr?.id||null, lr_no:nd(r.lr_no), dispatch_date:nd(r.dispatch_date), delivery_date:nd(r.delivery_date), status:st};
}
async function saveInvoices(rows) {
  const out = rows.map(toInvoice).filter(Boolean), skipped = rows.length-out.length;
  for (let n=0; n<out.length; n+=200) { const {error}=await sb.from('invoices').upsert(out.slice(n,n+200),{onConflict:'invoice_no',ignoreDuplicates:true}); if (error) return toast(error.message); }
  toast(`Imported ${out.length} invoices${skipped?` · skipped ${skipped} (dealer not found or fields missing)`:''}`); await refresh(); return out;
}
async function importInvoices(e) { const rows = await readCSV(e); if (rows) saveInvoices(rows); }
/* ---------- Invoice PDF reading (pdf.js text positions, no AI) ---------- */
const GST = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/;
const num = s => parseFloat(String(s||'').replace(/,/g,'')) || 0;
const MON = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const isoD = (y,m,d) => `${String(y).length===2?'20'+y:y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
function parseDate(s) {
  s = String(s||''); let m;
  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) return isoD(m[1],m[2],m[3]);
  if ((m = s.match(/(\d{1,2})[\s\-\/.]+([A-Za-z]{3})[A-Za-z]*[\s\-\/.,]+(\d{2,4})/)) && MON.includes(m[2].toLowerCase())) return isoD(m[3],MON.indexOf(m[2].toLowerCase())+1,m[1]);
  if ((m = s.match(/(\d{1,2})[\-\/.](\d{1,2})[\-\/.](\d{2,4})/))) return isoD(m[3],m[2],m[1]);
  return '';
}
function buildRows(items) {
  const its = items.filter(i=>i.s.trim()).map(i=>({...i,s:i.s.trim()})).sort((a,b)=>b.y-a.y||a.x-b.x), rows = []; let cur = null;
  its.forEach(it => { if (!cur || Math.abs(cur.y-it.y)>2.5) { cur = {y:it.y,a:[]}; rows.push(cur); } cur.a.push(it); });
  return rows.map(r => { const out = []; r.a.sort((a,b)=>a.x-b.x).forEach(c => { const p = out[out.length-1];
    if (p && c.x-(p.x+p.w) <= Math.max(3,(c.h||8)*0.4)) { p.s += ' '+c.s; p.w = c.x+c.w-p.x; p.parts.push({s:c.s,x:c.x,w:c.w}); } else out.push({s:c.s,x:c.x,w:c.w,h:c.h,parts:[{s:c.s,x:c.x,w:c.w}]}); }); return out; });
}
async function readPdf(file) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const doc = await pdfjsLib.getDocument({data: await file.arrayBuffer()}).promise; let flow = '', rows = [];
  for (let p=1; p<=doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent(); tc.items.forEach(it => { flow += it.str + (it.hasEOL ? '\n' : ' '); });
    rows.push(...buildRows(tc.items.map(it=>({s:it.str,x:it.transform[4],y:it.transform[5],w:it.width,h:it.height}))));
  }
  return {flow, rows, lines: rows.map(r=>r.map(c=>c.s).join(' ').replace(/\s+/g,' '))};
}
const classify = t => { const l = t.toLowerCase().replace(/\s+/g,' ').trim();
  if (/^(s\.?\s?no|sr\.?\s?no|sl\.?\s?no|sl|#|no\.?)$/.test(l)) return 'sno';
  if (/desc|particular|goods|item|product|article/.test(l)) return 'desc'; if (/hsn/.test(l)) return 'hsn'; if (/mrp/.test(l)) return 'mrp';
  if (/rate|price/.test(l)) return 'rate'; if (/pair|pcs|piece/.test(l)) return 'pairs'; if (/qty|quant|carton|case/.test(l)) return 'qty'; if (/disc/.test(l)) return 'disc';
  if (/uom|^unit/.test(l)) return 'uom'; if (/taxable|amount|amt|value/.test(l)) return 'taxable'; if (/gst|tax|%/.test(l)) return 'gst'; return ''; };
function readTable(rows) {
  const parts = r => r.flatMap(c=>c.parts||[c]), hi = rows.findIndex(r => { const k = new Set(parts(r).map(c=>classify(c.s)).filter(Boolean)); return k.has('desc') && k.size>=3; });
  if (hi<0) return null;
  const cols = []; parts(rows[hi]).forEach(c => { const k = classify(c.s); if (!k) return; const p = cols[cols.length-1]; if (p && p.k===k && c.x-p.x1<=30) p.x1 = c.x+c.w; else cols.push({k,x0:c.x,x1:c.x+c.w}); });
  const colOf = c => { const a = c.x, b = c.x+c.w; let best = null, bo = 0;
    cols.forEach(h => { const o = Math.min(b,h.x1)-Math.max(a,h.x0); if (o>bo) { bo = o; best = h; } }); if (best) return best;
    let bd = 1e9; cols.forEach(h => { const d = Math.min(Math.abs(b-h.x1),Math.abs(a-h.x0),Math.abs((a+b)/2-(h.x0+h.x1)/2)); if (d<bd) { bd = d; best = h; } }); return best; };
  const items = []; let total = null, prevItem = false;
  for (let r=hi+1; r<rows.length; r++) {
    const row = rows[r], text = row.map(c=>c.s).join(' ');
    if (/^(sub\s?total|total|grand total)\b/i.test(text)) { total = {}; row.forEach(c => { const h = colOf(c); if (h && /\d/.test(c.s)) total[h.k] = (total[h.k]||0)+num(c.s); }); break; }
    if (/remarks|amount in words|tax summary|terms|^page \d/i.test(text)) break;
    const o = {}; row.forEach(c => { const h = colOf(c); if (h) o[h.k] = ((o[h.k]||'')+' '+c.s).trim(); });
    const hasNum = ['rate','taxable','qty','pairs'].some(k=>o[k]&&/\d/.test(o[k]));
    if (hasNum && o.desc) { items.push({sno:+o.sno||items.length+1, desc:o.desc, mrp:num(o.mrp), qty:num(o.qty), pairs:num(o.pairs)||num(o.qty), rate:num(o.rate), disc:num(o.disc), uom:(o.uom||'').trim(), taxable:num(o.taxable), gst:num(o.gst)}); prevItem = true; }
    else if (!hasNum && o.desc && prevItem && items.length) items[items.length-1].desc += ' '+o.desc; else prevItem = false;
  }
  return {items, total};
}
const NN = '[\\d,]+(?:\\.\\d+)?', ITEM = new RegExp(`^(\\d+)\\s+(.+?)\\s+(${NN}|[—–−-])\\s+(${NN})\\s+(${NN})\\s+(${NN})\\s+(${NN})\\s+([A-Z]{2,4})\\s+(${NN})\\s+(\\d+(?:\\.\\d+)?)$`);
function parseInvoice(flow, lines, rows = []) {
  const f = flow.replace(/\s+/g,' '), w = [];
  const mNo = f.match(/(?:invoice|inv|bill|voucher|document|debit\s*note|credit\s*note|challan)\s*(?:no|number|num|#)\s*\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\/\-.]*)/i);
  const mDt = f.match(/(?:invoice|bill|voucher|document|inv\.?)\s*date\s*[:\-]?\s*([0-9A-Za-z][0-9A-Za-z\s\-\/.,]{5,22})/i) || f.match(/\bdate\s*[:\-]\s*([0-9A-Za-z][0-9A-Za-z\s\-\/.,]{5,22})/i);
  const date = mDt ? parseDate(mDt[1]) : '', dn = (f.match(/Delivery\s*(?:No|Note)\.?\s*:?\s*([A-Z0-9-]+)/i)||[])[1]||'';
  const gts = [...f.matchAll(/(grand\s*total|net\s*(?:amount|payable)|total\s*(?:amount|payable|invoice\s*value)|invoice\s*(?:total|value)|amount\s*payable)\s*:?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d+)?)/gi)], gm = gts.length ? gts[gts.length-1] : null;
  const bi = rows.findIndex(r=>/bill(?:ed)?\s*to|buyer|customer\s*name|sold\s*to|invoice\s*to|party\s*name/i.test(r.map(c=>c.s).join(' ')));
  let nm = ''; if (bi>=0) { const inl = rows[bi].map(c=>c.s).join(' ').match(/(?:bill(?:ed)?\s*to|buyer|customer\s*name|sold\s*to|invoice\s*to|party\s*name)\s*[:\-]\s*(.+)/i); nm = inl ? inl[1].trim() : ((rows[bi+1]||[])[0]?.s||''); }
  const all = f.match(new RegExp(GST.source,'g'))||[], gstin = bi>=0 ? (lines.slice(bi).join(' ').match(GST)||[])[0]||'' : (all.find(g=>g!==all[0])||'');
  const t = readTable(rows); let items = t ? t.items : [];
  if (!items.length) items = lines.map(l=>l.match(ITEM)).filter(Boolean).map(m=>({sno:+m[1],desc:m[2],mrp:num(m[3]),qty:num(m[4]),pairs:num(m[5]),rate:num(m[6]),disc:num(m[7]),uom:m[8],taxable:num(m[9]),gst:num(m[10])}));
  const tl = lines.map(l=>l.match(/^Total\s+([\d,.]+)\s+([\d,.]+)\s+([\d,.]+)$/)).find(Boolean), tt = t?.total, sum = k => items.reduce((s,x)=>s+x[k],0);
  const pairs = tt?.pairs || (tl?num(tl[2]):0) || sum('pairs'), taxable = tt?.taxable || (tl?num(tl[3]):0) || sum('taxable');
  if (f.length<30) w.push('No text found in this PDF. It may be a scan. Please type the details in.');
  else { if (!mNo) w.push('Invoice number not found. Please type it in.'); if (!date) w.push('Invoice date not found. Please choose it.'); if (!gm) w.push('Grand total not found. Please type it in.'); if (!nm) w.push('Customer name not found. Please pick the dealer.'); }
  if (f.length>=30) { if (!items.length) w.push('No article lines could be read from this PDF.');
    else if (tt||tl) { if (Math.abs(sum('pairs')-pairs)>0.5) w.push(`Article pairs (${sum('pairs')}) do not match the invoice total (${pairs}).`); if (taxable && Math.abs(sum('taxable')-taxable)>1) w.push('Article amounts do not add up to the invoice taxable total.'); } }
  return {invoice_no:mNo?mNo[1]:'', invoice_date:date, delivery_no:/^-+$/.test(dn)?'':dn, bill_name:nm, gstin, units:pairs, amount:gm?num(gm[2]):0, taxable, items, warnings:w, flow:f, doc_type:(rows[0]?.[0]?.s||'').trim(), seller:(rows[1]?.[0]?.s||'').trim()};
}
function matchDealer(p) {
  const key = s => String(s||'').toUpperCase().replace(/[^A-Z0-9]/g,''), T = key(p.bill_name), A = key(p.flow);
  let d = p.gstin && dealers.find(x=>x.gstin===p.gstin); if (d) return [d,'GSTIN'];
  d = T && dealers.find(x=>key(x.name)===T); if (d) return [d,'name'];
  d = [...dealers].sort((a,b)=>b.name.length-a.name.length).find(x=>key(x.name).length>8&&A.includes(key(x.name))); if (d) return [d,'name found in the invoice'];
  const tok = s => new Set(String(s||'').toUpperCase().split(/[^A-Z0-9]+/).filter(w=>w.length>2)), a = tok(p.bill_name); let best = null, sc = 0;
  dealers.forEach(x=>{ const b = tok(x.name), s = [...a].filter(w=>b.has(w)).length/Math.max(a.size,b.size,1); if (s>sc) { sc=s; best=x; } });
  return best&&sc>=0.6 ? [best,'similar name'] : [null,''];
}
async function importPdf(e) {
  const file = e.target.files[0]; e.target.value=''; if (!file) return; toast('Reading invoice…');
  try { const r = await readPdf(file), p = parseInvoice(r.flow, r.lines, r.rows); p.file = file; reviewInvoice(p); }
  catch (err) { toast('Could not open this PDF: '+err.message); }
}
function reviewInvoice(p) {
  const [d, how] = matchDealer(p);
  $('#drawerBody').innerHTML = `<h3 style="font-size:24px">Review invoice</h3><p class="muted">Check what was read from the PDF, choose a transporter, then save.</p>${p.via?`<p class="muted">Read with ${p.via}.${p.note?' '+esc(p.note):''}</p>`:''}${p.doc_type?`<p class="muted"><b>${esc(p.doc_type)}</b>${p.seller?' · from '+esc(p.seller):''}</p>`:''}${p.warnings.map(x=>`<p class="warn">${esc(x)}</p>`).join('')}
  <div class="form"><label>Invoice number<input id="rNo" value="${esc(p.invoice_no)}"></label><label>Invoice date<input id="rDt" type="date" value="${p.invoice_date}"></label>
  <label>Dealer<select id="rDl"><option value="">Select dealer</option>${p.bill_name?`<option value="__new" ${d?'':'selected'}>+ Create new dealer: ${esc(p.bill_name)}</option>`:''}${dealers.map(x=>`<option value="${x.id}" ${d&&x.id===d.id?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label>
  <small class="${d?'muted':'err'}">${d?'Matched by '+how+'.':'No existing dealer matches. A new dealer will be created from the bill-to details. Change this if it is wrong.'}</small>
  <label id="newD" hidden>Transit days for the new dealer<input id="rTd" type="number" min="1" value="3"></label>
  <div class="grid2"><label>Total pairs<input id="rU" type="number" value="${p.units}"></label><label>Amount (₹)<input id="rA" type="number" step="0.01" value="${p.amount}"></label></div>
  <label>Assign transporter<select id="rTr"><option value="">Assign later</option>${transporters.map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label><small class="muted" id="rExp"></small></div>
  ${itemsHtml({items:p.items})}<button class="btn primary" id="rSave" style="margin-top:14px">Save invoice</button>`;
  const upd = () => { const v = $('#rDl').value, dd = dealers.find(x=>x.id===v); $('#newD').hidden = v!=='__new'; const days = v==='__new' ? +$('#rTd').value||3 : dd?.transit_days||3, dt = $('#rDt').value;
    if (dt) { const x = new Date(dt+'T00:00'); x.setDate(x.getDate()+days); $('#rExp').textContent = 'Expected delivery: '+fmt(x.toISOString().slice(0,10)); } };
  ['rDl','rDt','rTd'].forEach(id=>$('#'+id).addEventListener('input',upd)); upd(); $('#rSave').onclick = () => saveReview(p, how); $('#drawer').hidden = false;
}
async function saveReview(p, how) {
  const no = $('#rNo').value.trim(), dt = $('#rDt').value, dv = $('#rDl').value; if (!no||!dt||!dv) return toast('Invoice number, date and dealer are required.');
  if (invoices.some(x=>x.invoice_no===no)) return toast('This invoice number is already in the system.');
  $('#rSave').disabled = true; let d = dealers.find(x=>x.id===dv);
  if (dv==='__new') { const n = Math.max(0,...dealers.map(x=>+((x.code||'').match(/^D(\d+)$/)||[0,0])[1]))+1;
    const r = await sb.from('dealers').insert({code:'D'+String(n).padStart(3,'0'),name:p.bill_name,gstin:p.gstin||null,transit_days:+$('#rTd').value||3}).select().single();
    if (r.error) { $('#rSave').disabled=false; return toast('Could not create dealer: '+r.error.message); } d = r.data; }
  else if (p.gstin && !d.gstin) await sb.from('dealers').update({gstin:p.gstin}).eq('id',d.id);
  const path = await upload(p.file, no.replace(/[^\w-]/g,'-'), 'invoice'), tr = $('#rTr').value, e = new Date(dt+'T00:00'); e.setDate(e.getDate()+(d.transit_days||3));
  const r = await sb.from('invoices').insert({invoice_no:no,invoice_date:dt,amount:+$('#rA').value||null,units:+$('#rU').value||null,dealer_id:d.id,expected_date:e.toISOString().slice(0,10),suggested_transporter_id:d.default_transporter_id,transporter_id:tr||null,status:tr?'assigned':'imported',items:p.items,source:'pdf',invoice_pdf:path,delivery_no:p.delivery_no||null}).select().single();
  if (r.error) { $('#rSave').disabled=false; return toast('Could not save: '+r.error.message); }
  const actor = me.name||'HQ'; await sb.from('activity_log').insert({invoice_id:r.data.id,actor,action:'Invoice imported from PDF'});
  if (tr) await sb.from('activity_log').insert({invoice_id:r.data.id,actor,action:'Assigned to '+tName(tr)});
  toast('Invoice saved'); await refresh(); closeDrawer();
  if (tr) { const n = await notify(r.data.id,'assigned'); toast(n.ok ? (n.queued ? 'Saved. WhatsApp queued until '+tName(tr)+' answers '+(n.waiting_for||[]).join(', ') : n.sent ? 'Saved. WhatsApp request sent to '+tName(tr) : 'Saved, but WhatsApp was not sent: '+((n.zenter&&(n.zenter.detail||n.zenter.reason))||'Zenter is not connected yet')) : 'Saved, but WhatsApp failed: '+n.error); await refresh(); }
  else openInvoice(r.data.id);
}
const itemsHtml = i => (i.items&&i.items.length) ? `<h4>Articles</h4><div style="overflow-x:auto"><table class="items"><tr><th>Article</th><th>Qty</th><th>Pairs</th><th>Rate</th><th>Amount</th></tr>${i.items.map(x=>`<tr><td>${esc(x.desc)}</td><td>${x.qty} ${esc(x.uom||'')}</td><td>${x.pairs}</td><td>${inr(x.rate)}</td><td>${inr(x.taxable)}</td></tr>`).join('')}</table></div>` : '';
const erpPanel = () => `<div class="panel"><h3>ERP integration (API)</h3><p class="muted">When your ERP creates an invoice it sends it here automatically. Use this once the ERP endpoint is ready; PDF upload keeps working meanwhile.</p>
<p><b>POST</b> ${location.origin}/api/invoice<br>Header: <code>x-api-key: YOUR_ERP_API_KEY</code></p><pre class="code">{
  "invoice_no": "JL/26-27/6617",
  "invoice_date": "2026-11-23",
  "dealer_name": "MARUTHI ENTERPRISES, KOTTARAKKARA",
  "dealer_gstin": "32AAIFM1585E1ZH",
  "units": 102, "amount": 36825.00,
  "delivery_no": "O1008226",
  "items": [{"desc":"FOOTWEAR JM1291 GENTS BLCK CASE BLCK 06X10","qty":2,"pairs":36,"rate":364,"taxable":12710.88}]
}</pre><p class="muted">You can also send an array in "invoices". Existing invoice numbers are skipped, and unknown dealers are created automatically.</p></div>`;
function mas() {
  $('#title').textContent = 'Masters';
  $('#actions').innerHTML = `<label class="btn">Import transporters<input type="file" accept=".csv" hidden id="impT"></label><label class="btn">Import dealers<input type="file" accept=".csv" hidden id="impD"></label>`;
  $('#view').innerHTML = `<div class="panel"><h3>Transporters (${transporters.length})</h3><p class="muted">The WhatsApp number is where assignment requests go (country code + number, no spaces, e.g. 919876543210).</p><table><tr><th>Name</th><th>Contact</th><th>Phone</th><th>WhatsApp number</th></tr>${transporters.map(t=>`<tr><td>${esc(t.name)}</td><td>${esc(t.contact)}</td><td>${esc(t.phone)}</td><td><div class="wa"><input data-wa="${t.id}" value="${esc(t.whatsapp_no||'')}" placeholder="91XXXXXXXXXX" inputmode="numeric"><button class="btn sm" data-wasave="${t.id}">Save</button></div></td></tr>`).join('')}</table></div>
  <div class="panel"><h3>Dealers (${dealers.length})</h3><table><tr><th>Code</th><th>Name</th><th>City</th><th>Transit days</th><th>Default transporter</th></tr>${dealers.map(d=>`<tr><td>${esc(d.code)}</td><td>${esc(d.name)}</td><td>${esc(d.city)}, ${esc(d.state)}</td><td>${d.transit_days}</td><td>${esc(tName(d.default_transporter_id))}</td></tr>`).join('')}</table></div>`;
  $('#view').insertAdjacentHTML('beforeend', erpPanel());
  document.querySelectorAll('[data-wasave]').forEach(b=>b.onclick=async()=>{ const v=document.querySelector(`[data-wa="${b.dataset.wasave}"]`).value.replace(/\D/g,''); if(v&&v.length<10) return toast('Enter the full number with country code.'); const {error}=await sb.from('transporters').update({whatsapp_no:v||null}).eq('id',b.dataset.wasave); toast(error?error.message:'WhatsApp number saved'); if(!error){const t=transporters.find(x=>x.id===b.dataset.wasave); if(t) t.whatsapp_no=v||null;} });
  $('#impT').onchange = async e => { const r=await readCSV(e); if(!r) return; const {error}=await sb.from('transporters').insert(r.map(x=>({name:x.name,contact:x.contact,phone:x.phone,email:x.email,whatsapp_no:(x.whatsapp_no||'').replace(/\D/g,'')||null}))); toast(error?error.message:'Transporters imported'); refresh(); };
  $('#impD').onchange = async e => { const r=await readCSV(e); if(!r) return; const {error}=await sb.from('dealers').upsert(r.map(x=>({code:x.code,name:x.name,city:x.city,state:x.state,...(x.gstin?{gstin:x.gstin}:{}),transit_days:+x.transit_days||3,default_transporter_id:transporters.find(t=>t.name===x.default_transporter)?.id||null})),{onConflict:'code'}); toast(error?error.message:'Dealers imported'); refresh(); };
}
/* ---------- WhatsApp journey page (HQ) ---------- */
function journey() {
  $('#title').textContent = 'WhatsApp journey'; $('#actions').innerHTML = '';
  const J = JourneyCore, c = st => invoices.filter(i=>i.status===st).length;
  const alerts = invoices.filter(i=>(i.escalated&&open_(i))||i.status==='rejected');
  const noWa = transporters.filter(t=>!t.whatsapp_no).length;
  $('#view').innerHTML = `<p class="muted" style="max-width:760px">Transporters do not log in. They answer on WhatsApp and the Zenter workflow updates this app through the API. HQ only works here: assign, watch progress, review POD.</p>
  ${noWa?`<p class="warn">${noWa} transporter${noWa>1?'s have':' has'} no WhatsApp number yet. Add it in Masters, otherwise assignment messages cannot be sent.</p>`:''}
  <div class="panel"><h3>Where invoices are in the journey</h3><div class="stages">${J.STAGES.map((s,n)=>`<button class="stage" data-drill="${s.status==='assigned'?'await':s.status==='delivered'?'pod':s.status==='closed'?'closed':'progress'}"><span class="sn">${n+1}</span><b>${c(s.status)}</b><span>${esc(s.label)}</span><small>${esc(s.who)} · ${s.tpl}</small></button>`).join('')}<button class="stage warnc" data-drill="trej"><span class="sn">!</span><b>${c('rejected')}</b><span>Rejected by transporter</span><small>HQ reassigns</small></button><button class="stage warnc" data-drill="silent"><span class="sn">!</span><b>${invoices.filter(i=>i.escalated&&open_(i)).length}</b><span>No-reply alerts</span><small>HQ calls the transporter</small></button></div></div>
  <div class="panel"><h3>Needs HQ attention (${alerts.length})</h3>${table(alerts)}</div>
  <div class="panel"><h3>Journey map</h3><p class="muted">The workflow built in Zenter. Green = WhatsApp message, orange = call to this app's API.</p><img class="map" src="zenter_workflow_journey.png" alt="Zenter workflow journey"></div>
  <div class="panel"><h3>WhatsApp message templates</h3><table><tr><th></th><th>Name</th><th>Sent when</th><th>Message</th></tr>${Object.entries(J.TEMPLATES).map(([k,t])=>`<tr><td><b>${k}</b></td><td>${esc(t.name)}</td><td>${esc(t.when)}</td><td><small>${esc(t.text).replace(/\n/g,'<br>')}${t.buttons?'<br><b>Buttons:</b> '+t.buttons.join(' / '):''}</small></td></tr>`).join('')}</table></div>
  <div class="panel"><h3>API used by the workflow</h3><p class="muted">One endpoint receives every transporter update. Each Zenter "API Call" block sends a different <code>event</code>. Full setup steps are in <code>ZENTER_SETUP.md</code>.</p><p><b>POST</b> ${location.origin}/api/journey &nbsp; Header: <code>x-api-key</code></p><table><tr><th>event</th><th>Sent when</th><th>Extra fields</th><th>Result in this app</th></tr>
  <tr><td><code>accepted</code></td><td>Transporter taps Accept</td><td>—</td><td>Status Accepted</td></tr><tr><td><code>rejected</code></td><td>Transporter taps Reject</td><td>reason</td><td>Status Rejected, HQ reassigns</td></tr><tr><td><code>lr</code></td><td>LR number received</td><td>lr_no, media_url</td><td>Status Dispatched</td></tr><tr><td><code>in_transit</code></td><td>Taps In transit</td><td>—</td><td>Status In transit</td></tr><tr><td><code>delay</code></td><td>Delay reason received</td><td>reason, revised_date</td><td>Delay shown, new due date</td></tr><tr><td><code>pod</code></td><td>POD received</td><td>media_url, excel_url</td><td>Status Delivered, POD to review</td></tr><tr><td><code>no_reply</code></td><td>Reminder unanswered</td><td>step</td><td>No-reply alert for HQ</td></tr></table></div>`;
}
sb.auth.getSession().then(({data})=>data.session&&boot());

/* In-app document viewer: opens an uploaded file (invoice, LR, POD) in a pop-up over the DMS. */
async function openDoc(path, label) {
  const {data,error}=await sb.storage.from('docs').createSignedUrl(path,3600); if(error||!data?.signedUrl) return toast('Could not open the file: '+(error?.message||'not found'));
  const url=data.signedUrl, isPdf=/\.pdf($|\?)/i.test(path); let m=document.getElementById('docView'); if(m) m.remove();
  m=document.createElement('div'); m.id='docView'; m.className='docview';
  m.innerHTML=`<div class="docbox" role="dialog" aria-label="${esc(label||'Document')}"><div class="dochead"><b>${esc(label||'Document')}</b><span><a class="link" target="_blank" rel="noopener" href="${url}">Open in new tab</a><button class="btn" type="button" id="docX">Close</button></span></div><div class="docbody">${isPdf?`<iframe src="${url}" title="${esc(label||'Document')}"></iframe>`:`<img src="${url}" alt="${esc(label||'Document')}">`}</div></div>`;
  const close=()=>{m.remove();document.removeEventListener('keydown',esc_);}, esc_=e=>{if(e.key==='Escape')close();};
  m.addEventListener('click',e=>{if(e.target===m)close();}); document.body.appendChild(m); document.getElementById('docX').onclick=close; document.addEventListener('keydown',esc_);
}

/* ---------- HQ emergency contact (sent to transporters when they tap "Talk to HQ") ---------- */
const HQK = [['hq_phone','Emergency phone','919876543210'],['hq_phone_alt','Second phone (optional)','919812345678'],['hq_hours','Working hours','9am to 7pm, Monday to Saturday'],['hq_note','Note for transporters','Call HQ for breakdowns, accidents or any problem with a load.']];
function hqContactPanel() {
  if (settings.__missing) return `<div class="panel" style="margin-top:18px"><h3>HQ emergency contact</h3><p class="warn">Run <b>migration_v4.sql</b> in Supabase to enable this.</p></div>`;
  return `<div class="panel" style="margin-top:18px"><h3>HQ emergency contact</h3><p class="muted">Transporters get this when they tap "Talk to HQ" on WhatsApp. Changes apply to the next message.</p>
  <div class="hqgrid">${HQK.map(([k,l,ph])=>`<label><span>${l}</span><input data-hq="${k}" value="${esc(settings[k]||'')}" placeholder="${esc(ph)}"></label>`).join('')}</div>
  <button class="btn primary" id="hqSave">Save contact</button></div>`;
}
function bindHqContact() {
  const b = $('#hqSave'); if (!b) return;
  b.onclick = async () => {
    const rows = [...document.querySelectorAll('[data-hq]')].map(e=>({key:e.dataset.hq, value:(e.dataset.hq.startsWith('hq_phone')?e.value.replace(/[^\d]/g,''):e.value.trim())}));
    const ph = rows.find(r=>r.key==='hq_phone').value; if (ph && ph.length<10) return toast('Enter the full phone number with country code.');
    const { error } = await sb.from('app_settings').upsert(rows.map(r=>({...r, updated_at:new Date().toISOString()})), {onConflict:'key'});
    toast(error ? 'Could not save: '+error.message : 'HQ contact saved'); if (!error) rows.forEach(r=>settings[r.key]=r.value);
  };
}

/* ---------- HQ updates on behalf of the transporter (lost phone, chat deleted, POD sent by email ...) ---------- */
function hqUpdateHtml(i) {
  const id = i.id, s = i.status, src = `<select id="hS">${['Phone call','Email','WhatsApp to HQ','Other'].map(x=>`<option>${x}</option>`).join('')}</select>`;
  let h = '';
  if (s==='assigned') h += `<button class="btn" onclick="hqUpdate('${id}','accepted')">Mark accepted</button>`;
  if (['assigned','accepted'].includes(s)) h += `<div class="row2"><input id="hLr" placeholder="LR number"><input id="hLrf" type="file"></div><button class="btn" onclick="hqUpdate('${id}','lr')">Save LR and dispatch</button>`;
  if (s==='dispatched') h += `<button class="btn" onclick="hqUpdate('${id}','in_transit')">Mark in transit</button>`;
  if (['dispatched','in_transit'].includes(s)) h += `<div class="row2"><input id="hDr" placeholder="Delay reason"><input id="hDd" type="date" min="${today()}"></div><button class="btn" onclick="hqUpdate('${id}','delay')">Save delay</button>
    <div class="row2"><input id="hPf" type="file" accept="image/*,.pdf"></div><button class="btn" onclick="hqUpdate('${id}','pod')">Mark delivered with POD</button>`;
  return `<details class="form hqupd"><summary><b>Update for the transporter</b> <span class="muted">(phone call, email, lost phone)</span></summary><p class="muted">Records the step as if the transporter had answered on WhatsApp, marked as done by HQ.</p><label class="muted">How did they tell you? ${src}</label>${h}</details>`;
}
async function hqUpdate(id, event) {
  const v = sel => ($(sel)||{}).value||'', f = sel => ($(sel)||{}).files?.[0], d = { source: v('#hS') };
  if (event==='lr') { d.lr_no = v('#hLr').trim(); if (!d.lr_no) return toast('Enter the LR number.'); const file=f('#hLrf'); if (file) { const p=await upload(file,id,'lr'); if(!p) return; d.media_url=p; } }
  if (event==='delay') { d.reason = v('#hDr').trim(); d.revised_date = v('#hDd'); if (!d.reason||!d.revised_date) return toast('Add a reason and a new date.'); }
  if (event==='pod') { const file=f('#hPf'); if (!file) return toast('Choose the POD file they sent.'); const p=await upload(file,id,'pod'); if(!p) return; d.media_url=p; }
  let r;
  if (sb.isDemo) {
    const i = invoices.find(x=>x.id===id), x = JourneyCore.applyEvent({...i, dealer:dName(i.dealer_id), city:dCity(i.dealer_id)}, event, d, (me.name||'HQ')+' for transporter ('+d.source+')');
    if (!x.ok) return toast(x.error);
    if (event==='pod') Object.assign(x.patch, {pod_url:d.media_url, pod_note:null});
    await sb.from('invoices').update(x.patch).eq('id',id); await sb.from('activity_log').insert(x.log.map(l=>({invoice_id:id, actor:l.actor, action:l.action, note:l.note||null}))); r = {ok:true};
  } else {
    try { const { data:{ session } } = await sb.auth.getSession();
      const res = await fetch(API_BASE+'/api/hq-update', {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer '+session.access_token}, body:JSON.stringify({invoice_id:id, event, ...d})});
      const j = await res.json().catch(()=>({})); r = res.ok ? j : {ok:false, error:j.error||('HTTP '+res.status)};
    } catch (e) { r = {ok:false, error:e.message}; }
  }
  toast(r.ok ? 'Updated for the transporter'+(r.released?' · queued load '+r.released.invoice_no+' sent':'') : 'Could not update: '+r.error);
  if (r.ok) { closeDrawer(); refresh(); }
}
async function sendNow(id) {
  const r = await notify(id, 'send_now');
  toast(r.ok ? (r.sent ? 'WhatsApp request sent' : 'WhatsApp not sent: '+((r.zenter&&(r.zenter.detail||r.zenter.reason))||'unknown')) : 'Could not send: '+r.error);
  closeDrawer(); refresh();
}

/* Reload one invoice's latest status, WhatsApp replies and history without closing the drawer. */
async function reloadInvoice(id, btn) { if (btn) { btn.disabled = true; btn.textContent = 'Refreshing…'; } await load(); await openInvoice(id); toast('Updated'); }

/* ---------- Notifications: bell with unread count + running banner for open alerts (HQ) ---------- */
const NOTE_RX = /^(ALERT|Rejected by transporter|Delay reported|Delivered, POD uploaded|WhatsApp not sent|WhatsApp queued)/;
const seenKey = () => 'dms_seen_' + (me && me.id || 'x');
const getSeen = () => { try { return localStorage.getItem(seenKey()) || ''; } catch { return ''; } };
const setSeen = v => { try { localStorage.setItem(seenKey(), v); } catch {} };
let notes = [], alertTimer;
const noteKind = a => /^ALERT/.test(a) ? 'alert' : /Rejected|not sent/.test(a) ? 'warn' : 'info';
async function loadAlerts() {
  const [{ data: logs }, { data: esc_ }] = await Promise.all([
    sb.from('activity_log').select('*').order('created_at', { ascending: false }).limit(150),
    sb.from('invoices').select('*').eq('escalated', true) ]);
  notes = (logs || []).filter(l => NOTE_RX.test(l.action || '')).slice(0, 40);
  const seen = getSeen(), unread = notes.filter(n => !seen || n.created_at > seen).length, n = $('#bellN');
  n.textContent = unread > 99 ? '99+' : unread; n.hidden = !unread;
  $('#bell').setAttribute('aria-label', unread ? unread + ' new notifications' : 'Notifications');
  const open = (esc_ || []).filter(i => ['assigned','accepted','dispatched','in_transit','delivered'].includes(i.status));
  const bar = $('#alertBar');
  if (!open.length) { bar.hidden = true; bar.innerHTML = ''; return; }
  const items = open.map(i => `<button class="ab-item" type="button" onclick="openInvoice('${i.id}')"><b>${esc(i.invoice_no)}</b> · ${esc(tName(i.transporter_id))}: ${esc(i.escalation_note || 'Needs HQ attention')}</button>`).join('<span class="ab-sep" aria-hidden="true">•</span>');
  bar.innerHTML = `<span class="ab-label">${open.length} alert${open.length > 1 ? 's' : ''}</span><div class="ab-track"><div class="ab-run${open.length > 1 || open[0].escalation_note?.length > 60 ? ' moving' : ''}">${items}${open.length > 1 ? '<span class="ab-sep" aria-hidden="true">•</span>' + items : ''}</div></div>`;
  bar.hidden = false;
}
function renderBell() {
  const seen = getSeen(), p = $('#bellPanel');
  p.innerHTML = `<div class="bp-head"><b>Notifications</b><button class="link" type="button" id="bpAll">Mark all as read</button></div>` +
    (notes.length ? `<ul>${notes.map(n => { const i = invoices.find(x => x.id === n.invoice_id); return `<li class="bp-${noteKind(n.action)}${!seen || n.created_at > seen ? ' new' : ''}"><button type="button" onclick="bellOpen('${n.invoice_id}')"><span class="bp-t"><b>${esc(i?.invoice_no || '')}</b> ${esc(n.action)}</span>${n.note ? `<span class="bp-n">${esc(n.note)}</span>` : ''}<span class="bp-d">${esc(n.actor || '')} · ${new Date(n.created_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></button></li>`; }).join('')}</ul>` : '<p class="muted bp-empty">No notifications yet.</p>');
  $('#bpAll').onclick = () => { if (notes[0]) setSeen(notes[0].created_at); loadAlerts().then(renderBell); };
}
function bellOpen(id) { toggleBell(false); openInvoice(id); }
function toggleBell(show) {
  const p = $('#bellPanel'), b = $('#bell'); show = show === undefined ? p.hidden : show;
  if (show) { renderBell(); p.hidden = false; b.setAttribute('aria-expanded', 'true'); if (notes[0]) setSeen(notes[0].created_at); $('#bellN').hidden = true; }
  else { p.hidden = true; b.setAttribute('aria-expanded', 'false'); }
}
function initAlerts() {
  $('#bellWrap').hidden = false;
  $('#bell').onclick = e => { e.stopPropagation(); toggleBell(); };
  document.addEventListener('click', e => { if (!$('#bellPanel').hidden && !e.target.closest('#bellWrap')) toggleBell(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#bellPanel').hidden) toggleBell(false); });
  loadAlerts(); clearInterval(alertTimer); alertTimer = setInterval(loadAlerts, 60000);
}
