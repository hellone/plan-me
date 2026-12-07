// plan-me — interface (JavaScript natif, sans étape de build)

// ---------- Utilitaires ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const DAYS_S = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

const toMin = (dt) => { const [d, t = '00:00'] = dt.split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return Date.UTC(y, m - 1, dd, h, mi) / 60000; };
const fromMin = (min) => new Date(min * 60000).toISOString().slice(0, 16);
const addDays = (date, n) => fromMin(toMin(date) + n * 1440).slice(0, 10);
const weekdayOf = (date) => (new Date(toMin(date) * 60000).getUTCDay() + 6) % 7;
const mondayOf = (date) => addDays(date, -weekdayOf(date));
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const workMin = (s) => Math.max(0, toMin(s.end) - toMin(s.start) - (s.break_minutes || 0));
const fmtH = (min) => { const h = Math.floor(min / 60); const m = Math.round(min % 60); return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`; };
const dShort = (date) => { const [, m, d] = date.split('-'); return `${Number(d)} ${MONTHS[Number(m) - 1]}`; };
const dLong = (date) => `${DAYS[weekdayOf(date)].toLowerCase()} ${dShort(date)}`;
const dTitle = (date) => `${DAYS[weekdayOf(date)]} ${dShort(date)}`;
const frDate = (date) => date ? date.split('-').reverse().join('/') : '';
const weekLabel = (w) => `Semaine du ${dShort(w)} au ${dShort(addDays(w, 6))} ${addDays(w, 6).slice(0, 4)}`;
const isoWeek = (date) => { const d = new Date(toMin(date) * 60000); d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((d - y) / 864e5 - 3 + ((y.getUTCDay() + 6) % 7)) / 7); };

async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'planning' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await r.json(); } catch { /* vide */ }
  if (r.status === 401 && !url.startsWith('api/login') && !url.startsWith('api/me/password')) { state.me = null; render(); throw new Error('Session expirée.'); }
  if (!r.ok) throw new Error(data?.error || `Erreur ${r.status}`);
  return data;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
}
const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'error'); } };

// Fenêtre modale : renvoie une promesse résolue à la soumission (ou null si fermeture)
function modal({ title, body, submit = 'Enregistrer', wide = false, extraButtons = '', onSubmit, onOpen }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-bg"><form class="modal ${wide ? 'wide' : ''}" novalidate>
      <header><h2>${esc(title)}</h2><button type="button" class="ghost" data-close aria-label="Fermer">✕</button></header>
      <div class="body">${body}</div>
      <footer>${extraButtons}<button type="button" data-close>Annuler</button>${submit ? `<button class="primary" type="submit">${esc(submit)}</button>` : ''}</footer>
    </form></div>`;
    const form = $('form', root);
    const close = (v) => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    $$('[data-close]', root).forEach((b) => b.addEventListener('click', () => close(null)));
    $('.modal-bg', root).addEventListener('mousedown', (e) => { if (e.target.classList.contains('modal-bg')) close(null); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      for (const el of $$('input[type=checkbox][name]', form)) {
        if ($$(`input[type=checkbox][name="${el.name}"]`, form).length > 1) data[el.name] = $$(`input[type=checkbox][name="${el.name}"]:checked`, form).map((c) => c.value);
        else data[el.name] = el.checked;
      }
      try {
        const r = onSubmit ? await onSubmit(data, form) : data;
        if (r !== false) close(r ?? data);
      } catch (err) { toast(err.message, 'error'); }
    });
    onOpen?.(form, close);
    setTimeout(() => $('input:not([type=hidden]),select,textarea', form)?.focus(), 30);
  });
}
const confirmBox = (text, ok = 'Confirmer', danger = false) => modal({ title: 'Confirmation', body: `<p>${esc(text)}</p>`, submit: ok, onOpen: (f) => danger && $('button[type=submit]', f).classList.add('danger', 'solid') }).then((r) => !!r);

// ---------- État ----------
const state = {
  me: null, managed: [], orgName: 'plan-me', ref: { sites: [], positions: [], users: [], rules: {} },
  siteId: Number(localStorage.getItem('siteId')) || null,
  week: mondayOf(todayStr()),
  planning: null, posFilter: '', counters: { requests: 0 },
};
const isManager = () => state.me && ['admin', 'manager'].includes(state.me.role);
const isAdmin = () => state.me?.role === 'admin';
const userById = (id) => state.ref.users.find((u) => u.id === id);
const posById = (id) => state.ref.positions.find((p) => p.id === id);
const siteById = (id) => state.ref.sites.find((s) => s.id === id);
const userName = (id) => userById(id)?.name || 'À pourvoir';
const posOptions = (sel) => `<option value="">— Aucun —</option>` + state.ref.positions.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');

async function loadRef() {
  state.ref = await api('GET', 'api/bootstrap');
  const allowed = isManager() ? state.managed : state.me.site_ids;
  if (!allowed.includes(state.siteId)) state.siteId = allowed[0] || null;
}
async function loadCounters() {
  try { state.counters = await api('GET', 'api/counters'); } catch { /* ignore */ }
  const b = $('#req-badge');
  if (b) { b.textContent = state.counters.requests; b.classList.toggle('hidden', !state.counters.requests); }
}

// ---------- Temps réel ----------
let es = null;
let reloadTimer = null;
function connectEvents() {
  es?.close();
  es = new EventSource('api/events');
  es.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(run(async () => {
      if (ev.type === 'ref') { await loadRef(); renderView(); return; }
      if (ev.type === 'requests') { loadCounters(); if (['demandes', 'echanges', 'conges'].includes(currentRoute())) renderView(); return; }
      if (ev.type === 'planning') {
        const r = currentRoute();
        if (r === 'planning' && (!ev.site_ids || ev.site_ids.includes(state.siteId))) await refreshPlanning();
        else if (['mon-planning', 'equipe-planning', 'besoins'].includes(r)) renderView();
        loadCounters();
      }
    }), 250);
  };
}

// ---------- Routage ----------
const currentRoute = () => (location.hash.replace(/^#\/?/, '').split('?')[0]) || (isManager() ? 'planning' : 'mon-planning');
window.addEventListener('hashchange', () => { $('.sidebar')?.classList.remove('open'); render(); });

async function start() {
  try {
    const st = await api('GET', 'api/setup-status');
    state.orgName = st.orgName;
    if (st.needsSetup) return renderSetup();
    const me = await api('GET', 'api/me');
    state.me = me.user; state.managed = me.managed_site_ids; state.orgName = me.orgName;
    await loadRef();
    connectEvents();
    loadCounters();
    render();
  } catch {
    state.me = null;
    renderLogin();
  }
}

function render() {
  if (!state.me) return renderLogin();
  document.title = `${state.orgName} – plan-me`;
  const r = currentRoute();
  const link = (route, label, extra = '') => `<a href="#/${route}" class="${r === route ? 'active' : ''}">${label}${extra}</a>`;
  const badge = `<span id="req-badge" class="badge ${state.counters.requests ? '' : 'hidden'}">${state.counters.requests}</span>`;
  $('#app').innerHTML = `
    <div class="topbar-mobile"><button id="menu-btn" aria-label="Menu">☰</button><strong>${esc(state.orgName)}</strong></div>
    <div class="layout">
      <nav class="sidebar">
        <div class="org"><img src="icon.svg" alt="">${esc(state.orgName)}</div>
        ${isManager() ? `<div class="section">Gestion</div>
          ${link('planning', '🗓️ Planning')}
          ${link('besoins', '📊 Besoins')}
          ${link('equipe', '👥 Équipe & sites')}
          ${link('demandes', '📥 Demandes', badge)}
          ${isAdmin() ? link('regles', '⚖️ Règles & paramètres') : ''}` : ''}
        <div class="section">Mon espace</div>
        ${link('mon-planning', '📅 Mon planning')}
        ${link('equipe-planning', '👀 Planning de l\'équipe')}
        ${link('dispos', '🕒 Mes disponibilités')}
        ${link('conges', '🌴 Mes congés')}
        ${link('echanges', '🔁 Échanges', isManager() ? '' : badge)}
        ${link('compte', '⚙️ Mon compte')}
        <div class="me"><div>${esc(state.me.name)}</div><div class="muted small">${({ admin: 'Administrateur', manager: 'Manager', employee: 'Salarié' })[state.me.role]}</div>
          <button class="sm" id="logout" style="margin-top:8px">Se déconnecter</button></div>
      </nav>
      <main class="main" id="view"></main>
    </div>`;
  $('#menu-btn').onclick = () => $('.sidebar').classList.toggle('open');
  $('#logout').onclick = run(async () => { await api('POST', 'api/logout'); es?.close(); state.me = null; location.hash = ''; renderLogin(); });
  renderView();
}

function renderView() {
  const v = $('#view');
  if (!v) return;
  const r = currentRoute();
  const views = {
    planning: isManager() && viewPlanning, besoins: isManager() && viewNeeds, equipe: isManager() && viewTeam,
    demandes: isManager() && viewRequests, regles: isAdmin() && viewRules,
    'mon-planning': viewMyPlanning, 'equipe-planning': viewTeamPlanning, dispos: viewAvail, conges: viewLeaves, echanges: viewSwaps, compte: viewAccount,
  };
  const fn = views[r] || (isManager() ? viewPlanning : viewMyPlanning);
  run(fn)(v);
}

// ---------- Connexion / installation ----------
function renderLogin() {
  $('#app').innerHTML = `<div class="auth"><form class="card" id="login">
    <h1>${esc(state.orgName)}</h1><p class="muted">Connectez-vous pour accéder au planning.</p>
    <div class="field"><label>E-mail</label><input name="email" type="email" autocomplete="username" required></div>
    <div class="field"><label>Mot de passe</label><input name="password" type="password" autocomplete="current-password" required></div>
    <button class="primary" style="width:100%;justify-content:center">Se connecter</button></form></div>`;
  $('#login').onsubmit = run(async (e) => {
    e.preventDefault();
    await api('POST', 'api/login', Object.fromEntries(new FormData(e.target)));
    start();
  });
}

function renderSetup() {
  $('#app').innerHTML = `<div class="auth"><form class="card" id="setup">
    <h1>Bienvenue 👋</h1><p class="muted">Première installation : créez le compte administrateur.</p>
    <div class="field"><label>Nom de l'entreprise</label><input name="orgName" required placeholder="Ma société"></div>
    <div class="field"><label>Votre nom</label><input name="name" required></div>
    <div class="field"><label>E-mail</label><input name="email" type="email" required></div>
    <div class="field"><label>Mot de passe (8 caractères min.)</label><input name="password" type="password" minlength="8" required></div>
    <div class="field checks"><label><input type="checkbox" name="demo"> Ajouter des données de démonstration (2 sites, 8 salariés)</label></div>
    <button class="primary" style="width:100%;justify-content:center">Créer et commencer</button></form></div>`;
  $('#setup').onsubmit = run(async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    d.demo = !!d.demo;
    await api('POST', 'api/setup', d);
    start();
  });
}

// ---------- Vue Planning (manager) ----------
function siteSelect(sites, id = 'site-sel') {
  return `<select id="${id}">${sites.map((s) => `<option value="${s.id}" ${s.id === state.siteId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`;
}
function bindSite(v, cb) {
  $('#site-sel', v)?.addEventListener('change', (e) => { state.siteId = Number(e.target.value); localStorage.setItem('siteId', state.siteId); cb(); });
}
function weekNav(v, cb) {
  $('#wk-prev', v).onclick = () => { state.week = addDays(state.week, -7); cb(); };
  $('#wk-next', v).onclick = () => { state.week = addDays(state.week, 7); cb(); };
  $('#wk-today', v).onclick = () => { state.week = mondayOf(todayStr()); cb(); };
  $('#wk-pick', v).onchange = (e) => { if (e.target.value) { state.week = mondayOf(e.target.value); cb(); } };
}
const weekNavHtml = () => `<button id="wk-prev" title="Semaine précédente">◀</button>
  <button id="wk-today">Aujourd'hui</button><button id="wk-next" title="Semaine suivante">▶</button>
  <input type="date" id="wk-pick" value="${state.week}" title="Aller à la date">`;

async function viewPlanning(v) {
  const sites = state.ref.sites.filter((s) => state.managed.includes(s.id));
  if (!sites.length) {
    v.innerHTML = `<div class="page-head"><h1>Planning</h1></div><div class="card"><p>Aucun site n'est encore configuré${isAdmin() ? '' : ' pour vous'}.</p>
      ${isAdmin() ? '<a class="btn" href="#/equipe">Créer un site</a>' : '<p class="muted">Demandez à un administrateur de vous rattacher à un site.</p>'}</div>`;
    return;
  }
  v.innerHTML = `
    <div class="page-head">
      <div><h1>${weekLabel(state.week)}</h1><div class="muted small">Semaine ${isoWeek(state.week)}</div></div>
      <div class="toolbar">${siteSelect(sites)}${weekNavHtml()}</div>
    </div>
    <div class="toolbar" style="margin-bottom:12px">
      <button class="primary" id="add-shift">＋ Créneau</button>
      <button id="gen">⚡ Générer automatiquement</button>
      <button id="tpl">📋 Modèles</button>
      <button id="copy-prev">⧉ Copier la semaine précédente</button>
      <span class="sep"></span>
      <select id="pos-filter"><option value="">Tous les postes</option>${state.ref.positions.map((p) => `<option value="${p.id}" ${String(p.id) === state.posFilter ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <span class="sep"></span>
      <button id="clear">🗑 Vider les brouillons</button>
      <a class="btn" id="csv" href="#">⬇ CSV</a>
      <button id="print">🖨</button>
      <button class="primary" id="publish">Publier</button>
    </div>
    <div id="pstats" class="row" style="margin-bottom:10px"></div>
    <div class="planning-wrap"><div class="pgrid" id="pgrid"></div></div>
    <div class="legend">
      <span><i class="sw" style="border:1px dashed #999"></i>Brouillon (non visible des salariés)</span>
      <span><i class="sw" style="box-shadow:0 0 0 2px var(--danger)"></i>Infraction</span>
      <span><i class="sw" style="box-shadow:0 0 0 2px var(--warn)"></i>Avertissement</span>
      <span><i class="sw" style="background:repeating-linear-gradient(135deg,#f4f5f8 0 4px,#e2e4ea 4px 8px)"></i>Absence</span>
      <span>Glisser-déposer pour déplacer · <b>Ctrl/Alt</b> + glisser pour dupliquer · double-clic pour créer</span>
    </div>
    <div class="side-grid">
      <div class="card"><h2>Alertes légales</h2><div id="alerts"></div></div>
      <div class="card"><h2>Besoins non couverts</h2><div id="uncovered"></div></div>
    </div>`;
  const reload = () => viewPlanning(v);
  bindSite(v, reload);
  weekNav(v, reload);
  $('#pos-filter', v).onchange = (e) => { state.posFilter = e.target.value; drawPlanning(); };
  $('#add-shift', v).onclick = () => shiftModal({ date: state.week });
  $('#gen', v).onclick = run(generateModal);
  $('#tpl', v).onclick = run(templatesModal);
  $('#copy-prev', v).onclick = run(async () => {
    if (!await confirmBox('Copier tous les créneaux de la semaine précédente dans cette semaine (en brouillon) ?', 'Copier')) return;
    const r = await api('POST', 'api/planning/copy-week', { site_id: state.siteId, from: addDays(state.week, -7), to: state.week });
    toast(`${r.copied} créneau(x) copié(s).`); refreshPlanning();
  });
  $('#clear', v).onclick = run(async () => {
    if (!await confirmBox('Supprimer tous les créneaux non publiés de cette semaine ?', 'Supprimer', true)) return;
    const r = await api('POST', 'api/planning/clear', { site_id: state.siteId, week: state.week, onlyDrafts: true });
    toast(`${r.deleted} créneau(x) supprimé(s).`); refreshPlanning();
  });
  $('#csv', v).href = `api/planning/export.csv?site=${state.siteId}&week=${state.week}`;
  $('#print', v).onclick = () => window.print();
  $('#publish', v).onclick = run(async () => {
    const drafts = state.planning.shifts.filter((s) => !s.published).length;
    const errs = state.planning.alerts.filter((a) => a.severity === 'error').length;
    if (!drafts) return toast('Rien à publier : tout est déjà publié.');
    if (!await confirmBox(`Publier ${drafts} créneau(x) ? Les salariés les verront dans leur planning.${errs ? ` Attention : ${errs} infraction(s) restent signalées.` : ''}`, 'Publier')) return;
    const r = await api('POST', 'api/planning/publish', { site_id: state.siteId, week: state.week });
    toast(`${r.published} créneau(x) publié(s).`); refreshPlanning();
  });
  await refreshPlanning();
}

async function refreshPlanning() {
  if (!state.siteId) return;
  state.planning = await api('GET', `api/planning?site=${state.siteId}&week=${state.week}`);
  drawPlanning();
}

function drawPlanning() {
  const p = state.planning;
  const grid = $('#pgrid');
  if (!p || !grid) return;
  const days = [...Array(7)].map((_, i) => addDays(p.week, i));
  const today = todayStr();
  const filter = state.posFilter ? Number(state.posFilter) : null;
  const shifts = p.shifts.filter((s) => !filter || s.position_id === filter);
  const alertsByShift = new Map();
  for (const a of p.alerts) for (const id of a.shift_ids) {
    if (!alertsByShift.has(id)) alertsByShift.set(id, []);
    alertsByShift.get(id).push(a);
  }
  const staff = p.staff.map(userById).filter(Boolean)
    .filter((u) => !filter || u.position_ids?.includes(filter) || shifts.some((s) => s.user_id === u.id))
    .sort((a, b) => a.name.localeCompare(b.name));

  // En-têtes avec couverture des besoins
  let html = `<div class="hcell">Salarié</div>`;
  for (const d of days) {
    const cov = p.coverage.filter((c) => c.date === d && (!filter || c.position_id === filter));
    const req = cov.reduce((t, c) => t + c.required, 0);
    const ok = cov.reduce((t, c) => t + Math.min(c.covered, c.required), 0);
    html += `<div class="hcell ${d === today ? 'today' : ''}">${DAYS_S[weekdayOf(d)]} <span class="d">${dShort(d)}</span>
      ${req ? `<div class="cov ${ok < req ? 'bad' : 'good'}">Besoins ${ok}/${req}</div>` : ''}</div>`;
  }

  const shiftCard = (s) => {
    const al = alertsByShift.get(s.id) || [];
    const sev = al.some((a) => a.severity === 'error') ? 'err' : al.some((a) => a.severity === 'warning') ? 'warn' : '';
    const pos = posById(s.position_id);
    const color = pos?.color || userById(s.user_id)?.color || '#4f7cff';
    return `<div class="shift ${s.published ? '' : 'draft'} ${sev}" draggable="true" data-id="${s.id}" style="border-left-color:${esc(color)}"
      title="${esc(al.map((a) => '• ' + a.message).join('\n'))}">
      <div class="t"><span>${s.start_time}–${s.end_time}</span>${sev ? `<span class="ic">${sev === 'err' ? '⛔' : '⚠️'}</span>` : ''}</div>
      <div class="p">${esc(pos?.name || '')}${s.break_minutes ? ` · ☕${s.break_minutes}′` : ''}</div></div>`;
  };

  // Ligne des créneaux à pourvoir
  const open = shifts.filter((s) => !s.user_id);
  html += `<div class="ecell open-row"><div class="name">🟡 À pourvoir</div><div class="hours">${open.length} créneau(x)</div></div>`;
  for (const d of days) {
    html += `<div class="pcell open-row ${d === today ? 'today' : ''}" data-user="" data-date="${d}">
      ${open.filter((s) => s.date === d).map(shiftCard).join('')}<button class="add" title="Ajouter">＋</button></div>`;
  }

  const rules = state.ref.rules;
  for (const u of staff) {
    const mine = p.shifts.filter((s) => s.user_id === u.id);
    const others = p.other_shifts.filter((s) => s.user_id === u.id);
    const total = [...mine, ...others].reduce((t, s) => t + workMin(s), 0);
    const contract = (u.contract_hours || 0) * 60;
    const pct = contract ? Math.min(100, (total / contract) * 100) : 0;
    const cls = total > rules.maxWeeklyHours * 60 ? 'max' : contract && total > contract ? 'over' : '';
    html += `<div class="ecell"><div class="name"><span class="dot" style="background:${esc(u.color)}"></span>${esc(u.name)}${isGerant(u) ? ' <span class="pill" style="font-size:11px;padding:0 6px">Gérant</span>' : ''}</div>
      <div class="hours">${fmtH(total)} / ${fmtH(contract)}${others.length ? ` <span title="Inclut les heures sur d'autres sites">(multi-site)</span>` : ''}</div>
      <div class="hbar"><i class="${cls}" style="width:${pct}%"></i></div></div>`;
    for (const d of days) {
      const leave = p.leaves.find((l) => l.user_id === u.id && l.start_date <= d && d <= l.end_date);
      const av = p.availabilities.filter((a) => a.user_id === u.id && (a.date ? a.date === d : a.weekday === weekdayOf(d)));
      const unav = av.filter((a) => a.kind === 'indispo');
      const dispo = av.filter((a) => a.kind === 'dispo');
      const full = (a) => a.start_time === '00:00' && a.end_time === '23:59';
      html += `<div class="pcell ${d === today ? 'today' : ''} ${leave?.status === 'approved' ? 'leave' : ''} ${unav.some(full) ? 'unavail' : ''}" data-user="${u.id}" data-date="${d}">
        ${leave ? `<span class="tag leave ${leave.status}">${leave.status === 'pending' ? '⏳ ' : ''}${esc(leave.type)}</span>` : ''}
        ${unav.map((a) => `<span class="tag unav" title="${esc(a.note)}">Indispo ${full(a) ? 'journée' : `${a.start_time}–${a.end_time}`}</span>`).join('')}
        ${dispo.map((a) => `<span class="tag dispo" title="${esc(a.note)}">Dispo ${full(a) ? 'journée' : `${a.start_time}–${a.end_time}`}</span>`).join('')}
        ${others.filter((s) => s.date === d).map((s) => `<span class="tag other">${s.start_time}–${s.end_time} · ${esc(s.site_name)}</span>`).join('')}
        ${shifts.filter((s) => s.user_id === u.id && s.date === d).map(shiftCard).join('')}
        <button class="add" title="Ajouter">＋</button></div>`;
    }
  }
  grid.innerHTML = html;

  // Statistiques
  const total = p.shifts.reduce((t, s) => t + workMin(s), 0);
  const drafts = p.shifts.filter((s) => !s.published).length;
  const errs = p.alerts.filter((a) => a.severity === 'error').length;
  const warns = p.alerts.filter((a) => a.severity === 'warning').length;
  $('#pstats').innerHTML = `<span class="stat">⏱ <b>${fmtH(total)}</b> planifiées</span>
    <span class="stat">📝 <b>${drafts}</b> brouillon(s)</span>
    <span class="stat" style="color:${errs ? 'var(--danger)' : 'inherit'}">⛔ <b>${errs}</b> infraction(s)</span>
    <span class="stat">⚠️ <b>${warns}</b> avertissement(s)</span>`;
  $('#publish').textContent = drafts ? `Publier (${drafts})` : 'Publié ✓';

  // Alertes
  const sevOrder = { error: 0, warning: 1, info: 2 };
  const al = [...p.alerts].sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || a.date.localeCompare(b.date));
  $('#alerts').innerHTML = al.length ? al.map((a) => `<div class="alert-item" data-ids="${a.shift_ids.join(',')}"><span class="sev ${a.severity}"></span>
    <div><b>${esc(userName(a.user_id))}</b> · <span class="muted">${dLong(a.date)}</span><br>${esc(a.message)}</div></div>`).join('')
    : '<div class="empty">✅ Aucune alerte cette semaine.</div>';
  $$('#alerts .alert-item').forEach((el) => el.onclick = () => {
    for (const id of el.dataset.ids.split(',')) {
      const c = $(`.shift[data-id="${id}"]`);
      if (c) { c.classList.remove('hl'); void c.offsetWidth; c.classList.add('hl'); c.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }
    }
  });
  const unc = p.coverage.filter((c) => c.covered < c.required);
  $('#uncovered').innerHTML = unc.length ? `<table class="list"><tbody>${unc.map((c) => `<tr><td>${dLong(c.date)}</td><td>${c.start_time}–${c.end_time}</td>
    <td>${esc(posById(c.position_id)?.name || 'Tout poste')}</td><td style="color:var(--danger)">${c.covered}/${c.required}</td>
    <td><button class="sm" data-fill="${c.date}|${c.start_time}|${c.end_time}|${c.position_id ?? ''}">＋</button></td></tr>`).join('')}</tbody></table>`
    : `<div class="empty">${p.coverage.length ? '✅ Tous les besoins sont couverts.' : 'Aucun besoin défini pour ce site. <a href="#/besoins">Définir les besoins</a>'}</div>`;
  $$('#uncovered [data-fill]').forEach((b) => b.onclick = () => {
    const [date, start_time, end_time, pos] = b.dataset.fill.split('|');
    shiftModal({ date, start_time, end_time, position_id: pos ? Number(pos) : null });
  });

  bindGrid(grid);
}

function bindGrid(grid) {
  let dragId = null;
  grid.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.shift');
    if (!card) return;
    dragId = Number(card.dataset.id);
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData('text/plain', String(dragId));
  });
  grid.addEventListener('dragend', (e) => { e.target.closest?.('.shift')?.classList.remove('dragging'); $$('.pcell.drop').forEach((c) => c.classList.remove('drop')); });
  grid.addEventListener('dragover', (e) => {
    const cell = e.target.closest('.pcell');
    if (!cell || dragId == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.ctrlKey || e.altKey || e.metaKey ? 'copy' : 'move';
    $$('.pcell.drop').forEach((c) => c !== cell && c.classList.remove('drop'));
    cell.classList.add('drop');
  });
  grid.addEventListener('drop', run(async (e) => {
    const cell = e.target.closest('.pcell');
    if (!cell || dragId == null) return;
    e.preventDefault();
    cell.classList.remove('drop');
    const s = state.planning.shifts.find((x) => x.id === dragId);
    dragId = null;
    if (!s) return;
    const user_id = cell.dataset.user ? Number(cell.dataset.user) : null;
    const date = cell.dataset.date;
    const copy = e.ctrlKey || e.altKey || e.metaKey;
    if (!copy && s.user_id === user_id && s.date === date) return;
    const body = { site_id: s.site_id, user_id, date, start_time: s.start_time, end_time: s.end_time, break_minutes: s.break_minutes, position_id: s.position_id, note: s.note };
    if (copy) await api('POST', 'api/shifts', body);
    else await api('PUT', `api/shifts/${s.id}`, body);
    await refreshPlanning();
    notifyNewAlerts(user_id, date);
  }));
  grid.addEventListener('click', (e) => {
    const card = e.target.closest('.shift');
    if (card) return shiftModal(state.planning.shifts.find((x) => x.id === Number(card.dataset.id)));
    const add = e.target.closest('.add');
    if (add) { const c = add.closest('.pcell'); shiftModal({ user_id: c.dataset.user ? Number(c.dataset.user) : null, date: c.dataset.date }); }
  });
  grid.addEventListener('dblclick', (e) => {
    if (e.target.closest('.shift')) return;
    const c = e.target.closest('.pcell');
    if (c) shiftModal({ user_id: c.dataset.user ? Number(c.dataset.user) : null, date: c.dataset.date });
  });
}

function notifyNewAlerts(userId, date) {
  if (!userId) return;
  const errs = state.planning.alerts.filter((a) => a.user_id === userId && a.severity === 'error' && (a.date === date || a.week));
  if (errs.length) toast(`⛔ ${userName(userId)} : ${errs[0].message}${errs.length > 1 ? ` (+${errs.length - 1})` : ''}`, 'error');
}

async function shiftModal(s = {}) {
  const isNew = !s.id;
  const staff = state.planning.staff.map(userById).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const alerts = isNew ? [] : state.planning.alerts.filter((a) => a.shift_ids.includes(s.id));
  const alertsHtml = ['error', 'warning', 'info'].map((sev) => {
    const l = alerts.filter((a) => a.severity === sev);
    return l.length ? `<div class="alerts-box ${sev}">${l.map((a) => esc(a.message)).join('<br>')}</div>` : '';
  }).join('');
  const r = await modal({
    title: isNew ? 'Nouveau créneau' : 'Modifier le créneau',
    body: `${alertsHtml}
      <div class="field"><label>Salarié</label><select name="user_id"><option value="">🟡 À pourvoir</option>
        ${staff.map((u) => `<option value="${u.id}" ${u.id === s.user_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
      <div class="grid3">
        <div class="field"><label>Date</label><input type="date" name="date" value="${s.date || state.week}" required></div>
        <div class="field"><label>Début</label><input type="time" name="start_time" value="${s.start_time || '09:00'}" required></div>
        <div class="field"><label>Fin</label><input type="time" name="end_time" value="${s.end_time || '17:00'}" required></div>
      </div>
      <div class="grid2">
        <div class="field"><label>Poste</label><select name="position_id">${posOptions(s.position_id)}</select></div>
        <div class="field"><label>Pause (minutes)</label><input type="number" min="0" step="5" name="break_minutes" value="${s.break_minutes ?? 0}"></div>
      </div>
      <div class="field"><label>Note</label><input name="note" value="${esc(s.note || '')}" maxlength="500"></div>
      <div class="muted small" id="dur"></div>
      ${!isNew ? `<p class="muted small">${s.published ? '✅ Publié — toute modification repasse le créneau en brouillon.' : '📝 Brouillon'}</p>` : ''}`,
    extraButtons: isNew ? '' : '<button type="button" class="danger left" id="del-shift">Supprimer</button>',
    onOpen: (f, close) => {
      const upd = () => {
        const d = f.date.value, a = f.start_time.value, b = f.end_time.value;
        if (!d || !a || !b) return;
        let st = toMin(`${d}T${a}`), en = toMin(`${d}T${b}`);
        if (en <= st) en += 1440;
        $('#dur', f).textContent = `Durée : ${fmtH(en - st)} · travail effectif : ${fmtH(Math.max(0, en - st - (Number(f.break_minutes.value) || 0)))}${en - st >= 0 && toMin(`${d}T${b}`) <= toMin(`${d}T${a}`) ? ' · se termine le lendemain' : ''}`;
      };
      ['date', 'start_time', 'end_time', 'break_minutes'].forEach((n) => f[n].addEventListener('input', upd));
      upd();
      $('#del-shift', f)?.addEventListener('click', run(async () => {
        await api('DELETE', `api/shifts/${s.id}`);
        close(null); toast('Créneau supprimé.'); refreshPlanning();
      }));
    },
    onSubmit: async (d) => {
      const body = { ...d, site_id: s.site_id || state.siteId, user_id: d.user_id || null, position_id: d.position_id || null };
      if (isNew) await api('POST', 'api/shifts', body);
      else await api('PUT', `api/shifts/${s.id}`, body);
      return true;
    },
  });
  if (r) {
    await refreshPlanning();
    notifyNewAlerts(r.user_id ? Number(r.user_id) : null, r.date);
  }
}

const isManagerRole = (u) => u.role === 'admin' || u.role === 'manager';
// Gérant = coché « Non salarié (gérant) » ou titulaire du poste « Gérant » (le rôle manager ne suffit pas)
const gerantPosId = () => state.ref.positions.find((p) => ['gérant', 'gerant'].includes(p.name.toLowerCase()))?.id;
const isGerant = (u) => !!u && (!!u.exempt || (gerantPosId() != null && (u.position_ids || []).includes(gerantPosId())));
// Poste « Gérant » : créé à la première utilisation
async function ensureGerantPosition() {
  let p = state.ref.positions.find((x) => x.name.toLowerCase() === 'gérant');
  if (!p) {
    const r = await api('POST', 'api/positions', { name: 'Gérant', color: '#1f2a44' });
    await loadRef();
    p = posById(r.id);
  }
  return p?.id ?? null;
}

async function generateModal() {
  const r = await modal({
    title: 'Génération automatique',
    body: `<p>Crée les créneaux manquants (en tenant compte, quand c'est possible, des <b>préférences horaires</b> des salariés) à partir des <a href="#/besoins">besoins</a> du site, en affectant les salariés
      selon leurs postes, contrats, disponibilités, congés et les règles légales configurées. Les créneaux sont créés en <b>brouillon</b>.</p>
      <div class="checks"><label><input type="checkbox" name="replaceDrafts"> Remplacer les brouillons existants de la semaine</label></div>`,
    submit: 'Générer',
    onSubmit: (d) => api('POST', 'api/planning/generate', { site_id: state.siteId, week: state.week, replaceDrafts: d.replaceDrafts }),
  });
  if (!r) return;
  await refreshPlanning();
  if (r.unfilled.length) {
    // Le gérant (manager / admin) peut reprendre lui-même les trous, sans tenir compte de son contrat
    // non salariés (gérants) d'abord, puis managers/admins
    const onSite = state.planning.staff.map(userById).filter(isGerant);
    const managers = onSite.length ? onSite : state.ref.users.filter((u) => u.active && isGerant(u));
    const def = managers.find((u) => u.id === state.me.id) || managers[0];
    await modal({
      title: `${r.created} créneau(x) créé(s)`, submit: managers.length ? 'Ajouter au gérant' : '', wide: true,
      body: `<p>Certains besoins n'ont pas pu être couverts (aucun salarié compatible sans enfreindre une règle).${managers.length ? ' Cochez ceux que le gérant prend lui-même :' : ''}</p>
      <table class="list"><tbody>${r.unfilled.map((u, i) => `<tr>
        ${managers.length ? `<td style="width:30px"><input type="checkbox" name="take" value="${i}" checked></td>` : ''}
        <td>${dLong(u.date)}</td><td>${u.start_time}–${u.end_time}</td><td>${esc(posById(u.position_id)?.name || 'Tout poste')}</td><td>manque ${u.missing}</td></tr>`).join('')}
        <tr class="hidden"><td><input type="checkbox" name="take" value=""></td></tr></tbody></table>
      ${managers.length > 1 ? `<div class="field" style="margin-top:12px"><label>Gérant</label><select name="manager">${managers.map((m) => `<option value="${m.id}" ${m.id === def.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></div>`
        : managers.length ? `<input type="hidden" name="manager" value="${def.id}"><p class="muted small">Les créneaux cochés seront ajoutés à ${esc(def.name)} (Gérant), en brouillon.</p>` : ''}
      <p class="muted small">Sinon, vous pouvez les ajouter manuellement dans la ligne « À pourvoir ».</p>`,
      onSubmit: async (d) => {
        const picked = (d.take || []).filter((x) => x !== '').map((i) => r.unfilled[Number(i)]);
        if (!picked.length) return true;
        const gerantPos = await ensureGerantPosition();
        await refreshPlanning();
        const mid = Number(d.manager);
        const mine = [...state.planning.shifts, ...(state.planning.other_shifts || [])].filter((s) => s.user_id === mid);
        const busy = (u) => mine.some((s) => s.start < u.end && s.end > u.start);
        const skipped = picked.filter(busy);
        for (const u of picked.filter((x) => !busy(x))) {
          await api('POST', 'api/shifts', {
            site_id: state.siteId, user_id: Number(d.manager), date: u.start.slice(0, 10), start_time: u.start.slice(11), end_time: u.end.slice(11),
            break_minutes: u.break_minutes || 0, position_id: u.position_id ?? gerantPos, note: '',
          });
        }
        const added = picked.length - skipped.length;
        toast(`${added} créneau(x) ajouté(s) au gérant.${skipped.length ? ` ${skipped.length} ignoré(s) : le gérant travaille déjà sur ces horaires.` : ''}`, skipped.length && !added ? 'error' : undefined);
        await refreshPlanning();
        return true;
      },
    });
  } else toast(`${r.created} créneau(x) créé(s). Tous les besoins sont couverts.`);
}

async function templatesModal() {
  const list = await api('GET', 'api/templates');
  await modal({
    title: 'Modèles de semaine', submit: '', wide: true,
    body: `<h3 style="margin-top:0">Enregistrer la semaine affichée comme modèle</h3>
      <div class="row"><input id="tpl-name" placeholder="Ex. Semaine type été" style="flex:1"><button type="button" class="primary" id="tpl-save">Enregistrer</button></div>
      <h3>Appliquer un modèle à la semaine affichée</h3>
      <div class="checks" style="margin-bottom:8px"><label><input type="checkbox" id="tpl-assign" checked> Conserver les salariés affectés</label></div>
      ${list.length ? `<table class="list"><tbody>${list.map((t) => `<tr><td><b>${esc(t.name)}</b><div class="muted small">${esc(siteById(t.site_id)?.name || '')} · ${t.count} créneaux</div></td>
        <td style="text-align:right"><button type="button" class="sm primary" data-apply="${t.id}">Appliquer</button> <button type="button" class="sm danger" data-del="${t.id}">Supprimer</button></td></tr>`).join('')}</tbody></table>`
        : '<div class="empty">Aucun modèle pour l\'instant.</div>'}`,
    onOpen: (f, close) => {
      $('#tpl-save', f).onclick = run(async () => {
        const name = $('#tpl-name', f).value.trim();
        if (!name) return toast('Donnez un nom au modèle.', 'error');
        const r = await api('POST', 'api/templates', { site_id: state.siteId, week: state.week, name });
        toast(`Modèle enregistré (${r.count} créneaux).`); close(null);
      });
      $$('[data-apply]', f).forEach((b) => b.onclick = run(async () => {
        const r = await api('POST', `api/templates/${b.dataset.apply}/apply`, { site_id: state.siteId, week: state.week, withAssignees: $('#tpl-assign', f).checked });
        toast(`${r.applied} créneau(x) ajouté(s) en brouillon.`); close(null); refreshPlanning();
      }));
      $$('[data-del]', f).forEach((b) => b.onclick = run(async () => {
        await api('DELETE', `api/templates/${b.dataset.del}`); close(null); templatesModal();
      }));
    },
  });
}

// ---------- Besoins ----------
async function viewNeeds(v) {
  const sites = state.ref.sites.filter((s) => state.managed.includes(s.id));
  if (!sites.length) { v.innerHTML = '<div class="card">Aucun site.</div>'; return; }
  const needs = await api('GET', `api/needs?site=${state.siteId}`);
  v.innerHTML = `<div class="page-head"><div><h1>Besoins en personnel</h1><div class="muted small">Semaine type : combien de personnes, sur quel poste, à quelles heures. Sert à la génération automatique et au suivi de couverture.</div></div>
    <div class="toolbar">${siteSelect(sites)}<button class="primary" id="add-need">＋ Besoin</button></div></div>
    <div class="card">${needs.length ? `<table class="list responsive"><thead><tr><th>Jour</th><th>Horaires</th><th>Poste</th><th>Pause</th><th>Effectif</th><th></th></tr></thead><tbody>
      ${needs.map((n) => `<tr><td>${DAYS[n.weekday]}</td><td>${n.start_time}–${n.end_time}</td>
        <td>${posById(n.position_id) ? `<span class="pill"><i class="dot" style="background:${esc(posById(n.position_id).color)}"></i>${esc(posById(n.position_id).name)}</span>` : 'Tout poste'}</td>
        <td>${n.break_minutes ? n.break_minutes + ' min' : '—'}</td><td>${n.count}</td>
        <td style="text-align:right"><button class="sm" data-edit="${n.id}">Modifier</button> <button class="sm danger" data-del="${n.id}">✕</button></td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">Aucun besoin défini. Ajoutez par exemple « Lun→Sam, 9h–13h, Vente, 2 personnes ».</div>'}</div>`;
  bindSite(v, () => viewNeeds(v));
  const form = (n = {}) => `
    ${n.id ? `<div class="field"><label>Jour</label><select name="weekday">${DAYS.map((d, i) => `<option value="${i}" ${i === n.weekday ? 'selected' : ''}>${d}</option>`).join('')}</select></div>`
      : `<div class="field"><label>Jours</label><div class="checks">${DAYS.map((d, i) => `<label><input type="checkbox" name="weekdays" value="${i}" ${i < 5 ? 'checked' : ''}>${d}</label>`).join('')}</div></div>`}
    <div class="grid2"><div class="field"><label>Début</label><input type="time" name="start_time" value="${n.start_time || '09:00'}" required></div>
    <div class="field"><label>Fin</label><input type="time" name="end_time" value="${n.end_time || '17:00'}" required></div></div>
    <div class="grid3"><div class="field"><label>Poste</label><select name="position_id">${posOptions(n.position_id)}</select></div>
    <div class="field"><label>Effectif</label><input type="number" min="1" name="count" value="${n.count || 1}"></div>
    <div class="field"><label>Pause (min)</label><input type="number" min="0" step="5" name="break_minutes" value="${n.break_minutes || 0}"></div></div>`;
  $('#add-need', v).onclick = run(async () => {
    const r = await modal({ title: 'Nouveau besoin', body: form(), onSubmit: (d) => {
      if (!d.weekdays?.length) throw new Error('Choisissez au moins un jour.');
      return api('POST', 'api/needs', { ...d, site_id: state.siteId });
    } });
    if (r) viewNeeds(v);
  });
  $$('[data-edit]', v).forEach((b) => b.onclick = run(async () => {
    const n = needs.find((x) => x.id === Number(b.dataset.edit));
    const r = await modal({ title: 'Modifier le besoin', body: form(n), onSubmit: (d) => api('PUT', `api/needs/${n.id}`, d) });
    if (r) viewNeeds(v);
  }));
  $$('[data-del]', v).forEach((b) => b.onclick = run(async () => { await api('DELETE', `api/needs/${b.dataset.del}`); viewNeeds(v); }));
}

// ---------- Équipe, sites, postes ----------
let teamTab = 'users';
async function viewTeam(v) {
  v.innerHTML = `<div class="page-head"><h1>Équipe & sites</h1></div>
    <div class="tabs"><button data-t="users" class="${teamTab === 'users' ? 'active' : ''}">Salariés</button>
    <button data-t="sites" class="${teamTab === 'sites' ? 'active' : ''}">Sites</button>
    <button data-t="positions" class="${teamTab === 'positions' ? 'active' : ''}">Postes</button></div><div id="team-body"></div>`;
  $$('.tabs button', v).forEach((b) => b.onclick = () => { teamTab = b.dataset.t; viewTeam(v); });
  const body = $('#team-body', v);
  const roleLbl = { admin: 'Administrateur', manager: 'Manager', employee: 'Salarié' };

  if (teamTab === 'users') {
    const users = state.ref.users;
    body.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><span class="muted">${users.filter((u) => u.active).length} actif(s)</span>
      <button class="primary" id="add-user">＋ Salarié</button></div>
      <div class="card"><table class="list responsive"><thead><tr><th>Nom</th><th>Rôle</th><th>Contrat</th><th>Sites</th><th>Postes</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr style="${u.active ? '' : 'opacity:.5'}"><td><span class="dot" style="background:${esc(u.color)}"></span> <b>${esc(u.name)}</b><div class="muted small">${esc(u.email || '')}</div></td>
        <td>${roleLbl[u.role] || ''}${u.active ? '' : ' (inactif)'}</td><td>${u.contract_hours ?? ''} h/sem.</td>
        <td>${(u.site_ids || []).map((id) => esc(siteById(id)?.name)).join(', ') || '—'}</td>
        <td>${(u.position_ids || []).map((id) => esc(posById(id)?.name)).join(', ') || '—'}</td>
        <td style="text-align:right"><button class="sm" data-edit="${u.id}">Modifier</button></td></tr>`).join('')}</tbody></table></div>`;
    $('#add-user', body).onclick = () => userModal();
    $$('[data-edit]', body).forEach((b) => b.onclick = () => userModal(userById(Number(b.dataset.edit))));
  }

  if (teamTab === 'sites') {
    body.innerHTML = `${isAdmin() ? '<div class="row" style="justify-content:flex-end;margin-bottom:12px"><button class="primary" id="add-site">＋ Site</button></div>' : ''}
      <div class="card"><table class="list"><tbody>${state.ref.sites.map((s) => `<tr><td><b>${esc(s.name)}</b><div class="muted small">${esc(s.address)}</div></td>
      <td>${state.ref.users.filter((u) => u.site_ids?.includes(s.id) && u.active).length} salarié(s)</td>
      <td style="text-align:right">${isAdmin() ? `<button class="sm" data-edit="${s.id}">Modifier</button> <button class="sm danger" data-del="${s.id}">Supprimer</button>` : ''}</td></tr>`).join('') || '<tr><td class="empty">Aucun site.</td></tr>'}</tbody></table></div>`;
    const siteForm = (s = {}) => `<div class="field"><label>Nom</label><input name="name" value="${esc(s.name || '')}" required></div>
      <div class="field"><label>Adresse</label><input name="address" value="${esc(s.address || '')}"></div>`;
    $('#add-site', body)?.addEventListener('click', run(async () => {
      const r = await modal({ title: 'Nouveau site', body: siteForm(), onSubmit: (d) => api('POST', 'api/sites', d) });
      if (r) { await loadMe(); await loadRef(); viewTeam(v); }
    }));
    $$('[data-edit]', body).forEach((b) => b.onclick = run(async () => {
      const s = siteById(Number(b.dataset.edit));
      const r = await modal({ title: 'Modifier le site', body: siteForm(s), onSubmit: (d) => api('PUT', `api/sites/${s.id}`, d) });
      if (r) { await loadRef(); viewTeam(v); }
    }));
    $$('[data-del]', body).forEach((b) => b.onclick = run(async () => {
      if (!await confirmBox('Supprimer ce site et TOUS ses créneaux, besoins et modèles ?', 'Supprimer', true)) return;
      await api('DELETE', `api/sites/${b.dataset.del}`); await loadMe(); await loadRef(); viewTeam(v);
    }));
  }

  if (teamTab === 'positions') {
    body.innerHTML = `<div class="row" style="justify-content:flex-end;margin-bottom:12px"><button class="primary" id="add-pos">＋ Poste</button></div>
      <div class="card"><table class="list"><tbody>${state.ref.positions.map((p) => `<tr><td><span class="pill"><i class="dot" style="background:${esc(p.color)}"></i>${esc(p.name)}</span></td>
      <td>${state.ref.users.filter((u) => u.position_ids?.includes(p.id) && u.active).length} salarié(s) qualifié(s)</td>
      <td style="text-align:right"><button class="sm" data-edit="${p.id}">Modifier</button> ${isAdmin() ? `<button class="sm danger" data-del="${p.id}">Supprimer</button>` : ''}</td></tr>`).join('') || '<tr><td class="empty">Aucun poste. Exemple : Accueil, Cuisine, Caisse…</td></tr>'}</tbody></table></div>`;
    const posForm = (p = {}) => `<div class="row"><div class="field" style="flex:1"><label>Nom</label><input name="name" value="${esc(p.name || '')}" required></div>
      <div class="field"><label>Couleur</label><input type="color" name="color" value="${esc(p.color || '#22a06b')}"></div></div>`;
    $('#add-pos', body).onclick = run(async () => {
      const r = await modal({ title: 'Nouveau poste', body: posForm(), onSubmit: (d) => api('POST', 'api/positions', d) });
      if (r) { await loadRef(); viewTeam(v); }
    });
    $$('[data-edit]', body).forEach((b) => b.onclick = run(async () => {
      const p = posById(Number(b.dataset.edit));
      const r = await modal({ title: 'Modifier le poste', body: posForm(p), onSubmit: (d) => api('PUT', `api/positions/${p.id}`, d) });
      if (r) { await loadRef(); viewTeam(v); }
    }));
    $$('[data-del]', body).forEach((b) => b.onclick = run(async () => {
      if (!await confirmBox('Supprimer ce poste ?', 'Supprimer', true)) return;
      await api('DELETE', `api/positions/${b.dataset.del}`); await loadRef(); viewTeam(v);
    }));
  }
}

async function loadMe() {
  const me = await api('GET', 'api/me');
  state.me = me.user; state.managed = me.managed_site_ids;
}

async function userModal(u = null) {
  const isNew = !u;
  u = u || { role: 'employee', contract_hours: 35, color: '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'), site_ids: state.siteId ? [state.siteId] : [], position_ids: [], active: true };
  const sites = state.ref.sites.filter((s) => state.managed.includes(s.id));
  const avail = isNew ? [] : await api('GET', `api/availabilities?user=${u.id}`);
  const prefs = isNew ? [] : await api('GET', `api/preferences?user=${u.id}`);
  const r = await modal({
    title: isNew ? 'Nouveau salarié' : u.name, wide: true,
    body: `<div class="grid2">
        <div class="field"><label>Nom complet</label><input name="name" value="${esc(u.name || '')}" required></div>
        <div class="field"><label>E-mail (identifiant)</label><input type="email" name="email" value="${esc(u.email || '')}" required></div>
        <div class="field"><label>Téléphone</label><input name="phone" value="${esc(u.phone || '')}"></div>
        <div class="field"><label>Heures/semaine au contrat</label><input type="number" step="0.5" min="0" name="contract_hours" value="${u.contract_hours}"></div>
        <div class="field"><label>Rôle</label><select name="role" ${isAdmin() ? '' : 'disabled'}>
          ${['employee', 'manager', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${({ employee: 'Salarié', manager: 'Manager', admin: 'Administrateur' })[r]}</option>`).join('')}</select></div>
        <div class="field"><label>Couleur</label><input type="color" name="color" value="${esc(u.color)}"></div>
      </div>
      <div class="field"><label>Sites</label><div class="checks">${sites.map((s) => `<label><input type="checkbox" name="site_ids" value="${s.id}" ${u.site_ids?.includes(s.id) ? 'checked' : ''}>${esc(s.name)}</label>`).join('') || '<span class="muted">Créez d\'abord un site.</span>'}<input type="checkbox" name="site_ids" value="" class="hidden"></div></div>
      <div class="field"><label>Postes maîtrisés</label><div class="checks">${state.ref.positions.map((p) => `<label><input type="checkbox" name="position_ids" value="${p.id}" ${u.position_ids?.includes(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('') || '<span class="muted">Aucun poste défini.</span>'}<input type="checkbox" name="position_ids" value="" class="hidden"></div></div>
      <div class="field"><label>${isNew ? 'Mot de passe initial (8 caractères min.)' : 'Nouveau mot de passe (laisser vide pour ne pas changer)'}</label><input type="text" name="password" autocomplete="off" ${isNew ? 'required minlength="8"' : ''}></div>
      <div class="checks field"><label><input type="checkbox" name="exempt" ${u.exempt ? 'checked' : ''}> Non salarié (gérant) : exempté des règles légales (repos, durées max, heures au contrat)</label></div>
      ${isNew ? '' : `<div class="checks field"><label><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Compte actif</label></div>
        <h3>Préférences horaires <button type="button" class="sm" id="add-pref">＋ Ajouter</button></h3>
        <p class="muted small" style="margin-top:0">Simples souhaits, utilisés par la génération automatique quand un besoin correspond.</p>${prefList(prefs)}
        <h3>Disponibilités déclarées</h3>${availList(avail, false)}`}`,
    extraButtons: !isNew && isAdmin() && u.id !== state.me.id ? '<button type="button" class="danger left" id="del-user">Supprimer</button>' : '',
    onOpen: (f, close) => {
      $('#add-pref', f)?.addEventListener('click', run(async () => { close(null); await prefModal(u.id); userModal(userById(u.id)); }));
      bindPrefDelete(f, () => { close(null); userModal(userById(u.id)); });
      $('#del-user', f)?.addEventListener('click', run(async () => {
        if (!await confirmBox(`Supprimer définitivement ${u.name} ? Ses créneaux passeront « à pourvoir ». Pour conserver l'historique, préférez désactiver le compte.`, 'Supprimer', true)) return;
        await api('DELETE', `api/users/${u.id}`); close(null); await loadRef(); renderView();
      }));
    },
    onSubmit: async (d) => {
      const body = { ...d, site_ids: (d.site_ids || []).filter(Boolean).map(Number), position_ids: (d.position_ids || []).filter(Boolean).map(Number) };
      if (!isAdmin()) delete body.role;
      if (!body.password) delete body.password;
      if (isNew) await api('POST', 'api/users', body);
      else await api('PUT', `api/users/${u.id}`, body);
    },
  });
  if (r) { await loadRef(); renderView(); }
}

// ---------- Demandes (manager) ----------
async function viewRequests(v) {
  const [{ leaves, types }, swaps] = await Promise.all([api('GET', 'api/leaves'), api('GET', 'api/swaps')]);
  const pending = leaves.filter((l) => l.status === 'pending' && (l.user_id !== state.me.id || isAdmin()));
  const toApprove = swaps.filter((w) => w.status === 'accepted' && state.managed.includes(w.site_id));
  v.innerHTML = `<div class="page-head"><h1>Demandes</h1><button class="primary" id="add-leave">＋ Saisir une absence</button></div>
    <div class="card"><h2>Congés à valider (${pending.length})</h2>
    ${pending.length ? `<table class="list responsive"><tbody>${pending.map((l) => `<tr><td><b>${esc(l.user_name)}</b></td><td>${esc(l.type)}</td>
      <td>du ${frDate(l.start_date)} au ${frDate(l.end_date)}</td><td class="muted">${esc(l.comment)}</td>
      <td style="text-align:right"><button class="sm primary" data-ok="${l.id}">Accepter</button> <button class="sm danger" data-ko="${l.id}">Refuser</button></td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">Aucune demande en attente.</div>'}</div>
    <div class="card"><h2>Échanges de créneaux à valider (${toApprove.length})</h2>
    ${toApprove.length ? `<table class="list responsive"><tbody>${toApprove.map((w) => `<tr><td>${dLong(w.date)} · ${w.start_time}–${w.end_time}<div class="muted small">${esc(w.site_name)}</div></td>
      <td><b>${esc(w.requester_name)}</b> → <b>${esc(w.taker_name)}</b><div class="muted small">${esc(w.message)}</div><div id="pv-${w.id}" class="small"></div></td>
      <td style="text-align:right"><button class="sm primary" data-sok="${w.id}">Valider</button> <button class="sm danger" data-sko="${w.id}">Refuser</button></td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">Aucun échange en attente.</div>'}</div>
    <div class="card"><h2>Historique des absences</h2>
    ${leaves.filter((l) => l.status !== 'pending').length ? `<table class="list responsive"><tbody>${leaves.filter((l) => l.status !== 'pending').slice(0, 100).map((l) => `<tr><td>${esc(l.user_name)}</td><td>${esc(l.type)}</td>
      <td>du ${frDate(l.start_date)} au ${frDate(l.end_date)}</td><td><span class="pill ${l.status}">${l.status === 'approved' ? 'Acceptée' : 'Refusée'}</span></td>
      <td style="text-align:right"><button class="sm danger" data-rm="${l.id}">Supprimer</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">—</div>'}</div>`;
  for (const w of toApprove) {
    api('GET', `api/swaps/${w.id}/preview`).then((r) => {
      const el = $(`#pv-${w.id}`);
      if (el) el.innerHTML = r.alerts.length ? r.alerts.map((a) => `<span style="color:${a.severity === 'error' ? 'var(--danger)' : '#8a5a00'}">⚠ ${esc(a.message)}</span>`).join('<br>') : '<span style="color:var(--ok)">✓ Aucune alerte légale</span>';
    }).catch(() => {});
  }
  const decide = (url, status) => run(async () => { await api('POST', url, { status }); loadCounters(); viewRequests(v); });
  $$('[data-ok]', v).forEach((b) => b.onclick = decide(`api/leaves/${b.dataset.ok}/decide`, 'approved'));
  $$('[data-ko]', v).forEach((b) => b.onclick = decide(`api/leaves/${b.dataset.ko}/decide`, 'refused'));
  $$('[data-sok]', v).forEach((b) => b.onclick = decide(`api/swaps/${b.dataset.sok}/decide`, 'approved'));
  $$('[data-sko]', v).forEach((b) => b.onclick = decide(`api/swaps/${b.dataset.sko}/decide`, 'refused'));
  $$('[data-rm]', v).forEach((b) => b.onclick = run(async () => {
    if (!await confirmBox('Supprimer cette absence ?', 'Supprimer', true)) return;
    await api('DELETE', `api/leaves/${b.dataset.rm}`); viewRequests(v);
  }));
  $('#add-leave', v).onclick = run(async () => {
    const users = state.ref.users.filter((u) => u.active);
    const r = await modal({ title: 'Saisir une absence', body: `<div class="field"><label>Salarié</label><select name="user_id">${users.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></div>
      ${leaveFields(types)}<p class="muted small">L'absence saisie par un manager est validée directement.</p>`,
      onSubmit: (d) => api('POST', 'api/leaves', { ...d, approve: true }) });
    if (r) viewRequests(v);
  });
}

const leaveFields = (types) => `<div class="field"><label>Type</label><select name="type">${types.map((t) => `<option>${esc(t)}</option>`).join('')}</select></div>
  <div class="grid2"><div class="field"><label>Du</label><input type="date" name="start_date" required value="${todayStr()}"></div>
  <div class="field"><label>Au (inclus)</label><input type="date" name="end_date" required value="${todayStr()}"></div></div>
  <div class="field"><label>Commentaire</label><input name="comment" maxlength="500"></div>`;

// ---------- Règles ----------
async function viewRules(v) {
  const s = await api('GET', 'api/settings');
  const r = s.rules;
  const f = (k, label, unit, step = 1) => `<div class="field"><label>${label}</label><div class="row"><input type="number" min="0" step="${step}" name="${k}" value="${r[k]}" style="width:110px"> <span class="muted">${unit}</span> <span class="muted small">(défaut ${s.defaults[k]})</span></div></div>`;
  v.innerHTML = `<div class="page-head"><h1>Règles & paramètres</h1></div>
    <form class="card" id="rules-form" style="max-width:720px">
      <h2>Entreprise</h2>
      <div class="field"><label>Nom affiché</label><input name="orgName" value="${esc(s.orgName)}"></div>
      <h2 style="margin-top:20px">Règles de contrôle du planning</h2>
      <p class="muted small">Valeurs par défaut issues du Code du travail (France). Ajustez-les selon votre convention collective ou accord d'entreprise
      (ex. HCR, commerce, propreté…). Les alertes sont recalculées immédiatement.</p>
      <div class="grid2">
        ${f('maxDailyHours', 'Durée quotidienne maximale de travail', 'heures', 0.5)}
        ${f('maxWeeklyHours', 'Durée hebdomadaire maximale', 'heures', 0.5)}
        ${f('maxAmplitudeHours', 'Amplitude journalière maximale', 'heures', 0.5)}
        ${f('minDailyRestHours', 'Repos quotidien minimal', 'heures', 0.5)}
        ${f('minWeeklyRestHours', 'Repos hebdomadaire minimal (consécutif)', 'heures', 0.5)}
        ${f('maxConsecutiveDays', 'Jours travaillés consécutifs maximum', 'jours')}
        ${f('breakAfterHours', 'Pause obligatoire au-delà de', 'heures', 0.5)}
        ${f('minBreakMinutes', 'Durée minimale de cette pause', 'minutes', 5)}
      </div>
      <div class="checks field"><label><input type="checkbox" name="warnOverContract" ${r.warnOverContract ? 'checked' : ''}> Signaler les heures au-delà du contrat (heures sup./complémentaires)</label></div>
      <div class="row"><button class="primary">Enregistrer</button><button type="button" id="reset">Rétablir les valeurs par défaut</button></div>
    </form>`;
  $('#rules-form', v).onsubmit = run(async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    const rules = {};
    for (const k of Object.keys(s.defaults)) rules[k] = typeof s.defaults[k] === 'boolean' ? !!d[k] : Number(d[k]);
    await api('PUT', 'api/settings', { rules, orgName: d.orgName });
    state.orgName = d.orgName || state.orgName;
    await loadRef();
    toast('Paramètres enregistrés.');
    render();
  });
  $('#reset', v).onclick = run(async () => { await api('PUT', 'api/settings', { rules: s.defaults }); await loadRef(); toast('Valeurs par défaut rétablies.'); viewRules(v); });
}

// ---------- Espace salarié ----------
async function viewMyPlanning(v) {
  const from = mondayOf(todayStr());
  const to = addDays(from, 34);
  const { shifts, leaves } = await api('GET', `api/my/shifts?from=${from}&to=${to}`);
  const swaps = await api('GET', 'api/swaps');
  const pendingSwap = new Set(swaps.filter((w) => ['open', 'accepted'].includes(w.status)).map((w) => w.shift_id));
  const icalUrl = new URL(`ical/${state.me.ical_token}.ics`, document.baseURI).href;
  let html = `<div class="page-head"><h1>Mon planning</h1></div>`;
  const today = todayStr();
  for (let w = from; w <= to; w = addDays(w, 7)) {
    const ws = shifts.filter((s) => s.date >= w && s.date <= addDays(w, 6));
    const wl = leaves.filter((l) => l.end_date >= w && l.start_date <= addDays(w, 6));
    html += `<div class="week-sum"><h2 style="margin:0">${w === from ? 'Cette semaine' : weekLabel(w)}</h2><span class="muted">${fmtH(ws.reduce((t, s) => t + workMin(s), 0))}</span></div>`;
    if (!ws.length && !wl.length) { html += '<div class="muted small" style="margin-bottom:10px">Aucun créneau publié.</div>'; continue; }
    for (let i = 0; i < 7; i++) {
      const d = addDays(w, i);
      const ds = ws.filter((s) => s.date === d);
      const dl = wl.filter((l) => l.start_date <= d && d <= l.end_date);
      if (!ds.length && !dl.length) continue;
      html += `<div class="day-group"><div class="day-title">${d === today ? '📍 Aujourd\'hui · ' : ''}${dTitle(d)}</div>
        ${dl.map((l) => `<div class="my-shift" style="border-left-color:#9aa1b2"><div><div class="big">${esc(l.type)}</div><div class="muted small">Absence validée</div></div></div>`).join('')}
        ${ds.map((s) => `<div class="my-shift" style="border-left-color:${esc(s.position_color || '#4f7cff')}">
          <div><div class="big">${s.start_time} – ${s.end_time}</div>
          <div class="muted small">${esc(s.position_name || 'Service')} · ${esc(s.site_name)}${s.break_minutes ? ` · pause ${s.break_minutes} min` : ''}${s.note ? ` · ${esc(s.note)}` : ''}</div></div>
          ${s.date >= today ? (pendingSwap.has(s.id) ? '<span class="pill accepted">Échange en cours</span>' : `<button class="sm" data-swap="${s.id}">🔁 Échanger</button>`) : ''}</div>`).join('')}</div>`;
    }
  }
  html += `<div class="card" style="margin-top:20px"><h2>📲 Synchroniser avec mon agenda</h2>
    <p class="muted small">Abonnez-vous à ce lien depuis Google Agenda, Apple Calendrier ou Outlook pour voir vos créneaux publiés sur votre téléphone. Ne le partagez pas.</p>
    <div class="copy"><input readonly value="${esc(icalUrl)}" id="ical"><button id="copy-ical">Copier</button></div></div>`;
  v.innerHTML = html;
  $('#copy-ical', v).onclick = () => { navigator.clipboard?.writeText(icalUrl).then(() => toast('Lien copié.'), () => { $('#ical', v).select(); }); };
  $$('[data-swap]', v).forEach((b) => b.onclick = () => swapModal(shifts.find((s) => s.id === Number(b.dataset.swap)), () => viewMyPlanning(v)));
}

async function swapModal(s, done) {
  const colleagues = state.ref.users.filter((u) => u.id !== state.me.id && u.active && u.site_ids?.includes(s.site_id));
  const r = await modal({
    title: 'Proposer mon créneau',
    body: `<p><b>${dLong(s.date)}</b>, ${s.start_time}–${s.end_time} · ${esc(s.site_name)}</p>
      <div class="field"><label>À qui ?</label><select name="target_user_id"><option value="">Tous les collègues du site (bourse aux créneaux)</option>
      ${colleagues.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Message</label><input name="message" maxlength="300" placeholder="Ex. Rendez-vous médical"></div>
      <p class="muted small">Le collègue doit accepter, puis un manager valide l'échange.</p>`,
    submit: 'Envoyer la demande',
    onSubmit: (d) => api('POST', 'api/swaps', { shift_id: s.id, target_user_id: d.target_user_id || null, message: d.message }),
  });
  if (r) { toast('Demande envoyée.'); done(); }
}

async function viewTeamPlanning(v) {
  const allowedIds = isManager() ? state.managed : state.me.site_ids;
  const sites = state.ref.sites.filter((s) => allowedIds.includes(s.id));
  if (!sites.length) { v.innerHTML = '<div class="page-head"><h1>Planning de l\'équipe</h1></div><div class="card">Vous n\'êtes rattaché à aucun site.</div>'; return; }
  const { shifts } = await api('GET', `api/team-planning?site=${state.siteId}&week=${state.week}`);
  let html = `<div class="page-head"><div><h1>Planning de l'équipe</h1><div class="muted small">${weekLabel(state.week)} · créneaux publiés</div></div>
    <div class="toolbar">${siteSelect(sites)}${weekNavHtml()}</div></div><div class="card">`;
  for (let i = 0; i < 7; i++) {
    const d = addDays(state.week, i);
    const ds = shifts.filter((s) => s.date === d);
    html += `<div class="team-day"><div class="day-title">${dTitle(d)}</div>
      ${ds.length ? ds.map((s) => `<div class="team-line"><span class="dot" style="background:${esc(userById(s.user_id)?.color || '#ccc')}"></span>
        <span class="who">${s.user_id === state.me.id ? '<b>Moi</b>' : esc(userName(s.user_id))}</span><span>${s.start_time}–${s.end_time}</span>
        <span class="muted small" style="width:90px;text-align:right">${esc(posById(s.position_id)?.name || '')}</span></div>`).join('') : '<div class="muted small">—</div>'}</div>`;
  }
  v.innerHTML = html + '</div>';
  const reload = () => viewTeamPlanning(v);
  bindSite(v, reload);
  weekNav(v, reload);
}

// Préférences horaires : regroupées par plage identique sur plusieurs jours
function prefGroups(list) {
  const groups = new Map();
  for (const p of list) {
    const k = [p.site_id, p.position_id, p.start_time, p.end_time, p.note].join('|');
    if (!groups.has(k)) groups.set(k, { ...p, days: [], ids: [] });
    const g = groups.get(k); g.days.push(p.weekday); g.ids.push(p.id);
  }
  return [...groups.values()];
}
const prefList = (list) => list.length ? `<table class="list responsive"><tbody>${prefGroups(list).map((g) => `<tr>
  <td><b>${g.days.length === 7 ? 'Tous les jours' : g.days.sort().map((d) => DAYS_S[d]).join(', ')}</b></td><td>${g.start_time}–${g.end_time}</td>
  <td>${esc(posById(g.position_id)?.name || 'Poste habituel')}</td><td>${esc(siteById(g.site_id)?.name || 'Tous ses sites')}</td>
  <td class="muted">${esc(g.note)}</td><td style="text-align:right"><button type="button" class="sm danger" data-delpref="${g.ids.join(',')}">✕</button></td></tr>`).join('')}</tbody></table>`
  : '<div class="empty">Aucune préférence horaire.</div>';
async function prefModal(userId) {
  const u = userId === state.me.id ? state.me : (userById(userId) || state.me);
  const sites = state.ref.sites.filter((s) => (u.site_ids || []).includes(s.id));
  return modal({
    title: 'Nouvelle préférence horaire',
    body: `<p class="muted small">Un simple souhait : la génération automatique utilise ces horaires quand un besoin correspond et qu'aucune règle n'est enfreinte, sinon elle les ignore.</p>
      <div class="field"><label>Jours</label><div class="checks">${DAYS.map((d, i) => `<label><input type="checkbox" name="weekdays" value="${i}">${d}</label>`).join('')}</div></div>
      <div class="grid2"><div class="field"><label>De</label><input type="time" name="start_time" value="10:00" required></div>
      <div class="field"><label>À</label><input type="time" name="end_time" value="14:00" required></div></div>
      <div class="grid2"><div class="field"><label>Poste</label><select name="position_id"><option value="">Poste habituel</option>${state.ref.positions.filter((p) => !u.position_ids || u.position_ids.includes(p.id)).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Site</label><select name="site_id"><option value="">Tous ses sites</option>${sites.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div></div>
      <div class="field"><label>Note (facultatif)</label><input name="note" maxlength="200"></div>`,
    onSubmit: (d) => {
      if (!d.weekdays?.length) throw new Error('Choisissez au moins un jour.');
      return api('POST', 'api/preferences', { ...d, user_id: userId, site_id: d.site_id || null, position_id: d.position_id || null });
    },
  });
}
const bindPrefDelete = (root, after) => $$('[data-delpref]', root).forEach((b) => b.onclick = run(async () => {
  for (const id of b.dataset.delpref.split(',')) await api('DELETE', `api/preferences/${id}`);
  after();
}));

const availList = (list, canDelete = true) => list.length ? `<table class="list responsive"><tbody>${list.map((a) => `<tr>
  <td><span class="pill ${a.kind === 'dispo' ? 'approved' : 'refused'}">${a.kind === 'dispo' ? 'Disponible' : 'Indisponible'}</span></td>
  <td>${a.date ? `le ${frDate(a.date)}` : `chaque ${DAYS[a.weekday].toLowerCase()}`}</td>
  <td>${a.start_time === '00:00' && a.end_time === '23:59' ? 'toute la journée' : `${a.start_time}–${a.end_time}`}</td>
  <td class="muted">${esc(a.note)}</td>${canDelete ? `<td style="text-align:right"><button class="sm danger" data-del="${a.id}">✕</button></td>` : ''}</tr>`).join('')}</tbody></table>`
  : '<div class="empty">Aucune disponibilité déclarée.</div>';

async function viewAvail(v) {
  const [list, prefs] = await Promise.all([api('GET', 'api/availabilities'), api('GET', 'api/preferences')]);
  v.innerHTML = `<div class="page-head"><div><h1>Mes disponibilités</h1><div class="muted small">Vos indisponibilités sont respectées par la génération automatique ; vos disponibilités vous rendent prioritaire.</div></div>
    <button class="primary" id="add-av">＋ Ajouter</button></div><div class="card">${availList(list)}</div>
    <div class="page-head" style="margin-top:20px"><div><h2 style="margin:0">Mes préférences horaires</h2><div class="muted small">Les horaires où vous préférez travailler : pris en compte quand c'est possible.</div></div>
    <button id="add-pref">＋ Ajouter</button></div><div class="card">${prefList(prefs)}</div>`;
  bindPrefDelete(v, () => viewAvail(v));
  $('#add-pref', v).onclick = run(async () => { if (await prefModal(state.me.id)) viewAvail(v); });
  $$('[data-del]', v).forEach((b) => b.onclick = run(async () => { await api('DELETE', `api/availabilities/${b.dataset.del}`); viewAvail(v); }));
  $('#add-av', v).onclick = run(async () => {
    const r = await modal({
      title: 'Déclarer une disponibilité',
      body: `<div class="field"><label>Type</label><select name="kind"><option value="indispo">Je ne suis pas disponible</option><option value="dispo">Je suis disponible / volontaire</option></select></div>
        <div class="field"><label>Récurrence</label><select name="mode"><option value="week">Chaque semaine</option><option value="date">Une date précise</option></select></div>
        <div class="field" id="f-days"><label>Jours</label><div class="checks">${DAYS.map((d, i) => `<label><input type="checkbox" name="weekdays" value="${i}">${d}</label>`).join('')}</div></div>
        <div class="field hidden" id="f-date"><label>Date</label><input type="date" name="date"></div>
        <div class="checks field"><label><input type="checkbox" name="allday" checked> Toute la journée</label></div>
        <div class="grid2 hidden" id="f-hours"><div class="field"><label>De</label><input type="time" name="start_time" value="08:00"></div><div class="field"><label>À</label><input type="time" name="end_time" value="12:00"></div></div>
        <div class="field"><label>Note (facultatif)</label><input name="note" maxlength="200" placeholder="Ex. cours, garde d'enfant…"></div>`,
      onOpen: (f) => {
        f.mode.onchange = () => { $('#f-days', f).classList.toggle('hidden', f.mode.value !== 'week'); $('#f-date', f).classList.toggle('hidden', f.mode.value !== 'date'); };
        f.allday.onchange = () => $('#f-hours', f).classList.toggle('hidden', f.allday.checked);
      },
      onSubmit: (d) => {
        const body = { kind: d.kind, note: d.note, start_time: d.allday ? '00:00' : d.start_time, end_time: d.allday ? '23:59' : d.end_time };
        if (d.mode === 'date') { if (!d.date) throw new Error('Choisissez une date.'); body.date = d.date; }
        else { if (!d.weekdays?.length) throw new Error('Choisissez au moins un jour.'); body.weekdays = d.weekdays; }
        return api('POST', 'api/availabilities', body);
      },
    });
    if (r) viewAvail(v);
  });
}

async function viewLeaves(v) {
  const { leaves, types } = await api('GET', 'api/leaves');
  const mine = leaves.filter((l) => l.user_id === state.me.id);
  const label = { pending: 'En attente', approved: 'Acceptée', refused: 'Refusée' };
  v.innerHTML = `<div class="page-head"><h1>Mes congés & absences</h1><button class="primary" id="add-leave">＋ Nouvelle demande</button></div>
    <div class="card">${mine.length ? `<table class="list responsive"><tbody>${mine.map((l) => `<tr><td><b>${esc(l.type)}</b></td><td>du ${frDate(l.start_date)} au ${frDate(l.end_date)}</td>
      <td class="muted">${esc(l.comment)}</td><td><span class="pill ${l.status}">${label[l.status]}</span></td>
      <td style="text-align:right">${l.status === 'pending' ? `<button class="sm danger" data-del="${l.id}">Annuler</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<div class="empty">Aucune demande.</div>'}</div>`;
  $$('[data-del]', v).forEach((b) => b.onclick = run(async () => { await api('DELETE', `api/leaves/${b.dataset.del}`); viewLeaves(v); }));
  $('#add-leave', v).onclick = run(async () => {
    const r = await modal({ title: 'Demande d\'absence', body: leaveFields(types), submit: 'Envoyer', onSubmit: (d) => api('POST', 'api/leaves', d) });
    if (r) { toast(r.status === 'approved' ? 'Absence enregistrée.' : 'Demande envoyée à votre manager.'); viewLeaves(v); }
  });
}

async function viewSwaps(v) {
  const swaps = await api('GET', 'api/swaps');
  const label = { open: 'Ouverte', accepted: 'Acceptée, en attente du manager', approved: 'Validée', refused: 'Refusée', cancelled: 'Annulée' };
  const mine = swaps.filter((w) => w.requester_id === state.me.id);
  const offers = swaps.filter((w) => w.requester_id !== state.me.id && w.status === 'open' && (w.target_user_id === state.me.id || !w.target_user_id) && state.me.site_ids.includes(w.site_id));
  const taken = swaps.filter((w) => w.taker_id === state.me.id);
  const line = (w, actions = '') => `<tr><td><b>${dLong(w.date)}</b> · ${w.start_time}–${w.end_time}<div class="muted small">${esc(w.site_name)}${w.position_id ? ' · ' + esc(posById(w.position_id)?.name || '') : ''}</div></td>
    <td>${esc(w.requester_name)}${w.target_name ? ` → ${esc(w.target_name)}` : ' → tous'}${w.taker_name ? `<div class="small">Repris par ${esc(w.taker_name)}</div>` : ''}<div class="muted small">${esc(w.message)}</div></td>
    <td><span class="pill ${w.status}">${label[w.status]}</span></td><td style="text-align:right">${actions}</td></tr>`;
  v.innerHTML = `<div class="page-head"><div><h1>Échanges de créneaux</h1><div class="muted small">Proposez un créneau depuis « Mon planning ». Un collègue l'accepte, puis un manager valide.</div></div></div>
    <div class="card"><h2>Créneaux proposés par mes collègues (${offers.length})</h2>
      ${offers.length ? `<table class="list responsive"><tbody>${offers.map((w) => line(w, `<button class="sm primary" data-take="${w.id}">Je le prends</button>`)).join('')}</tbody></table>` : '<div class="empty">Aucune proposition.</div>'}</div>
    <div class="card"><h2>Mes demandes</h2>
      ${mine.length ? `<table class="list responsive"><tbody>${mine.map((w) => line(w, ['open', 'accepted'].includes(w.status) ? `<button class="sm danger" data-cancel="${w.id}">Annuler</button>` : '')).join('')}</tbody></table>` : '<div class="empty">Aucune demande.</div>'}</div>
    ${taken.length ? `<div class="card"><h2>Créneaux que j'ai repris</h2><table class="list responsive"><tbody>${taken.map((w) => line(w)).join('')}</tbody></table></div>` : ''}`;
  $$('[data-take]', v).forEach((b) => b.onclick = run(async () => { await api('POST', `api/swaps/${b.dataset.take}/accept`); toast('Accepté. Le manager doit valider.'); loadCounters(); viewSwaps(v); }));
  $$('[data-cancel]', v).forEach((b) => b.onclick = run(async () => { await api('POST', `api/swaps/${b.dataset.cancel}/cancel`); viewSwaps(v); }));
}

async function viewAccount(v) {
  v.innerHTML = `<div class="page-head"><h1>Mon compte</h1></div>
    <div class="card" style="max-width:520px"><p><b>${esc(state.me.name)}</b><br><span class="muted">${esc(state.me.email)}</span></p>
      <p class="muted small">Contrat : ${state.me.contract_hours} h/semaine</p>
      <form id="pw"><h2>Changer de mot de passe</h2>
        <div class="field"><label>Mot de passe actuel</label><input type="password" name="current" required autocomplete="current-password"></div>
        <div class="field"><label>Nouveau mot de passe (8 caractères min.)</label><input type="password" name="password" minlength="8" required autocomplete="new-password"></div>
        <button class="primary">Mettre à jour</button></form>
      <h2 style="margin-top:22px">Lien agenda</h2>
      <p class="muted small">Si votre lien d'abonnement agenda a été partagé par erreur, régénérez-le (l'ancien cessera de fonctionner).</p>
      <button id="reset-ical">Régénérer le lien agenda</button></div>`;
  $('#pw', v).onsubmit = run(async (e) => {
    e.preventDefault();
    await api('POST', 'api/me/password', Object.fromEntries(new FormData(e.target)));
    e.target.reset(); toast('Mot de passe modifié.');
  });
  $('#reset-ical', v).onclick = run(async () => { const r = await api('POST', 'api/me/ical-reset'); state.me.ical_token = r.ical_token; toast('Nouveau lien généré (voir « Mon planning »).'); });
}

start();
