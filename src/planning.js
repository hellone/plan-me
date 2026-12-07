import { checkUser, unavailableFor, availableFor } from './rules.js';
import { getRules } from './db.js';
import { addDays, dateOf, slot, toMin, weekday, workMin, fromMin } from './util.js';

const MIN_SEGMENT = 60; // durée minimale d'un créneau créé pour combler un trou (minutes)

export function userContext(db, userId, from, to) {
  const user = db.prepare('SELECT id, contract_hours, exempt FROM users WHERE id = ?').get(userId);
  const shifts = db.prepare(`SELECT id, site_id, user_id, position_id, start, end, break_minutes, published FROM shifts
    WHERE user_id = ? AND start >= ? AND start < ? ORDER BY start`).all(userId, addDays(from, -8), addDays(to, 9));
  const leaves = db.prepare(`SELECT start_date, end_date, type FROM leaves
    WHERE user_id = ? AND status = 'approved' AND end_date >= ? AND start_date <= ?`).all(userId, addDays(from, -8), addDays(to, 8));
  const availabilities = db.prepare('SELECT * FROM availabilities WHERE user_id = ?').all(userId);
  return { user, shifts, leaves, availabilities };
}

export function alertsForUsers(db, userIds, from, to) {
  const rules = getRules(db);
  const out = [];
  for (const uid of new Set(userIds.filter(Boolean))) {
    const c = userContext(db, uid, from, to);
    if (!c.user || c.user.exempt) continue; // non salarié : aucune règle légale
    for (const a of checkUser(c.shifts, { rules, contractHours: c.user.contract_hours, leaves: c.leaves, availabilities: c.availabilities, from, to })) {
      out.push({ ...a, user_id: uid });
    }
  }
  return out;
}

const matchesPosition = (shift, need) => need.position_id == null || shift.position_id === need.position_id;

/**
 * Profil de couverture d'un besoin : découpe la plage [ws, we[ en intervalles élémentaires
 * avec le nombre de créneaux présents sur chacun. Plusieurs créneaux bout à bout couvrent donc un besoin.
 */
function profile(shifts, ws, we) {
  const pts = new Set([ws, we]);
  for (const s of shifts) {
    const a = toMin(s.start), b = toMin(s.end);
    if (a > ws && a < we) pts.add(a);
    if (b > ws && b < we) pts.add(b);
  }
  const sorted = [...pts].sort((x, y) => x - y);
  const out = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    out.push({ a, b, n: shifts.filter((s) => toMin(s.start) <= a && toMin(s.end) >= b).length });
  }
  return out;
}

function needShifts(shifts, need, date) {
  const s = slot(date, need.start_time, need.end_time);
  const ws = toMin(s.start), we = toMin(s.end);
  return { ws, we, list: shifts.filter((x) => x.user_id && matchesPosition(x, need) && toMin(x.start) < we && toMin(x.end) > ws) };
}

// Plages où l'effectif présent est inférieur au besoin, fusionnées
function deficits(shifts, need, date) {
  const { ws, we, list } = needShifts(shifts, need, date);
  const segs = [];
  for (const p of profile(list, ws, we)) {
    if (p.n >= need.count) continue;
    const last = segs[segs.length - 1];
    if (last && last.b === p.a) last.b = p.b;
    else segs.push({ a: p.a, b: p.b });
  }
  return segs;
}

function coveredLevel(shifts, need, date) {
  const { ws, we, list } = needShifts(shifts, need, date);
  return Math.min(...profile(list, ws, we).map((p) => p.n));
}

export function coverage(db, siteId, week) {
  const needs = db.prepare('SELECT * FROM needs WHERE site_id = ? ORDER BY weekday, start_time').all(siteId);
  const shifts = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ? AND user_id IS NOT NULL')
    .all(siteId, addDays(week, -1), addDays(week, 7));
  return needs.map((n) => {
    const date = addDays(week, n.weekday);
    return { need_id: n.id, date, position_id: n.position_id, start_time: n.start_time, end_time: n.end_time, required: n.count, covered: coveredLevel(shifts, n, date) };
  });
}

/**
 * Génère automatiquement les créneaux d'une semaine :
 *  1. les préférences horaires des salariés sont placées en premier (si aucune règle n'est enfreinte) ;
 *  2. les besoins restant non couverts sont complétés en répartissant les heures de contrat restantes.
 */
export function generate(db, siteId, week, { replaceDrafts = false } = {}) {
  const rules = getRules(db);
  const weekEnd = addDays(week, 6);
  if (replaceDrafts) {
    db.prepare('DELETE FROM shifts WHERE site_id = ? AND start >= ? AND start < ? AND published = 0').run(siteId, week, addDays(week, 7));
  }
  const needs = db.prepare('SELECT * FROM needs WHERE site_id = ? ORDER BY weekday, start_time').all(siteId);
  const employees = db.prepare(`SELECT u.id, u.name, u.contract_hours FROM users u JOIN user_sites us ON us.user_id = u.id
    WHERE us.site_id = ? AND u.active = 1`).all(siteId);
  const posOf = new Map();
  for (const r of db.prepare('SELECT user_id, position_id FROM user_positions').all()) {
    if (!posOf.has(r.user_id)) posOf.set(r.user_id, new Set());
    posOf.get(r.user_id).add(r.position_id);
  }
  const ctx = new Map(employees.map((e) => [e.id, userContext(db, e.id, week, weekEnd)]));
  const siteShifts = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ?').all(siteId, addDays(week, -1), addDays(week, 7));
  const insert = db.prepare(`INSERT INTO shifts (site_id, user_id, position_id, start, end, break_minutes, note, published)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);

  let tmpId = -1;
  const errCount = (c, extra) => c.user.exempt ? 0 : checkUser(extra ? [...c.shifts, extra] : c.shifts, {
    rules, contractHours: c.user.contract_hours, leaves: c.leaves, availabilities: c.availabilities, from: week, to: weekEnd,
  }).filter((a) => a.severity === 'error').length;
  const baseErrors = new Map([...ctx].map(([id, c]) => [id, errCount(c)]));
  const plannedMin = (c) => c.shifts.filter((x) => dateOf(x.start) >= week && dateOf(x.start) <= weekEnd).reduce((t, x) => t + workMin(x), 0);
  // pause : celle du besoin si le créneau le couvre entièrement, et au moins la pause légale au-delà du seuil
  const breakFor = (durationMin, needBreak = 0, needDuration = Infinity) => {
    const base = durationMin >= needDuration ? needBreak : 0;
    return rules.breakAfterHours && durationMin > rules.breakAfterHours * 60 ? Math.max(base, rules.minBreakMinutes) : base;
  };
  const onLeave = (c, date) => c.leaves.some((l) => l.start_date <= date && date <= l.end_date);
  const overlapsExisting = (c, cand) => c.shifts.some((x) => toMin(x.start) < toMin(cand.end) && toMin(x.end) > toMin(cand.start));

  const place = (e, c, cand, note) => {
    const r = insert.run(siteId, e.id, cand.position_id, cand.start, cand.end, cand.break_minutes, note);
    const real = { ...cand, id: Number(r.lastInsertRowid), user_id: e.id, site_id: siteId };
    c.shifts.push(real);
    c.shifts.sort((a, b) => toMin(a.start) - toMin(b.start));
    baseErrors.set(e.id, errCount(c));
    siteShifts.push(real);
    return real;
  };

  // ---- 1. Préférences horaires ----
  // Une préférence n'est qu'un souhait : elle n'est utilisée que là où un besoin reste à couvrir
  // (sur un poste du salarié), et seulement si aucune règle n'est enfreinte. Sinon on l'ignore.
  const prefs = db.prepare(`SELECT * FROM preferences WHERE (site_id = ? OR site_id IS NULL) ORDER BY weekday, start_time`).all(siteId);
  const preferred = [];
  for (const p of prefs) {
    const e = employees.find((x) => x.id === p.user_id);
    if (!e || !(e.contract_hours > 0)) continue; // contrat à 0 h (gérant) : jamais placé d'office, même sur ses préférences
    const c = ctx.get(e.id);
    const date = addDays(week, p.weekday);
    if (onLeave(c, date)) continue;
    const s = slot(date, p.start_time, p.end_time);
    const ps = toMin(s.start), pe = toMin(s.end);
    const mine = posOf.get(e.id) || new Set();
    for (const n of needs) {
      if (n.weekday !== p.weekday) continue;
      if (p.position_id != null ? n.position_id !== p.position_id : (n.position_id != null && !mine.has(n.position_id))) continue;
      const ns = slot(date, n.start_time, n.end_time);
      for (const seg of deficits(siteShifts, n, date)) {
        const a = Math.max(seg.a, ps), b = Math.min(seg.b, pe);
        if (b - a < MIN_SEGMENT) continue;
        const cand = { id: tmpId--, site_id: siteId, position_id: n.position_id, start: fromMin(a), end: fromMin(b), break_minutes: 0 };
        cand.break_minutes = breakFor(b - a, n.break_minutes || 0, toMin(ns.end) - toMin(ns.start));
        if (overlapsExisting(c, cand) || unavailableFor(c.availabilities, cand)) continue;
        if (errCount(c, cand) > baseErrors.get(e.id)) continue;
        preferred.push(place(e, c, cand, ''));
      }
    }
  }

  // ---- 2. Besoins restant à couvrir ----
  const created = [];
  const extended = new Set();
  const unfilled = [];
  for (const n of needs) {
    const date = addDays(week, n.weekday);
    const blocked = []; // plages sans candidat ou trop courtes
    for (let guard = 0; guard < 200; guard++) {
      const seg = deficits(siteShifts, n, date).find((d) => !blocked.some((b) => b.a === d.a && b.b === d.b));
      if (!seg) break;
      const dur = seg.b - seg.a;
      const cand = { id: tmpId--, site_id: siteId, position_id: n.position_id, start: fromMin(seg.a), end: fromMin(seg.b), break_minutes: 0 };
      const ns = slot(date, n.start_time, n.end_time);
      cand.break_minutes = breakFor(dur, n.break_minutes || 0, toMin(ns.end) - toMin(ns.start));
      if (dur < MIN_SEGMENT) { blocked.push(seg); continue; }
      let best = null;
      for (const e of employees) {
        if (!(e.contract_hours > 0)) continue; // contrat à 0 h (ex. gérant) : jamais placé d'office, les trous lui sont proposés
        if (n.position_id != null && !posOf.get(e.id)?.has(n.position_id)) continue;
        const c = ctx.get(e.id);
        if (onLeave(c, date) || overlapsExisting(c, cand)) continue;
        if (unavailableFor(c.availabilities, cand)) continue;
        const planned = plannedMin(c);
        const remaining = e.contract_hours * 60 - planned;
        if (remaining - workMin(cand) < -600) continue; // évite de dépasser le contrat de plus de 10h
        // Créneau du salarié collé à ce trou : on le prolonge plutôt que d'en créer un second
        const adj = c.shifts.find((x) => x.site_id === siteId && x.position_id === cand.position_id && (x.end === cand.start || x.start === cand.end));
        let merged = null;
        if (adj) {
          const st = adj.start < cand.start ? adj.start : cand.start;
          const en = adj.end > cand.end ? adj.end : cand.end;
          const d2 = toMin(en) - toMin(st);
          merged = { ...adj, start: st, end: en, break_minutes: Math.max(adj.break_minutes || 0, breakFor(d2)) };
          const others = c.shifts.filter((x) => x.id !== adj.id);
          const errs = c.user.exempt ? 0 : checkUser([...others, merged], { rules, contractHours: c.user.contract_hours, leaves: c.leaves, availabilities: c.availabilities, from: week, to: weekEnd })
            .filter((a) => a.severity === 'error').length;
          if (errs > baseErrors.get(e.id)) merged = null;
        }
        if (!merged && errCount(c, cand) > baseErrors.get(e.id)) continue;
        // priorité : volontaire déclaré, puis prolongation d'un créneau existant, puis heures restantes au contrat
        const score = (availableFor(c.availabilities, cand) ? 100000 : 0) + (merged ? 50000 : 0)
          + remaining * 10 - planned / 100;
        if (!best || score > best.score) best = { e, c, score, merged, adj };
      }
      if (!best) {
        const missing = n.count - Math.min(...profile(needShifts(siteShifts, n, date).list, seg.a, seg.b).map((p) => p.n));
        unfilled.push({ need_id: n.id, date, start: fromMin(seg.a), end: fromMin(seg.b), start_time: fromMin(seg.a).slice(11), end_time: fromMin(seg.b).slice(11), position_id: n.position_id, break_minutes: cand.break_minutes, missing });
        blocked.push(seg);
        continue;
      }
      if (best.merged) {
        const m = best.merged;
        db.prepare("UPDATE shifts SET start = ?, end = ?, break_minutes = ?, updated_at = datetime('now') WHERE id = ?").run(m.start, m.end, m.break_minutes, m.id);
        for (const list of [best.c.shifts, siteShifts]) {
          const i = list.findIndex((x) => x.id === m.id);
          if (i >= 0) list[i] = { ...list[i], start: m.start, end: m.end, break_minutes: m.break_minutes };
        }
        best.c.shifts.sort((a, b) => toMin(a.start) - toMin(b.start));
        baseErrors.set(best.e.id, errCount(best.c));
        if (!created.some((x) => x.id === m.id)) extended.add(m.id);
      } else created.push(place(best.e, best.c, cand, ''));
    }
  }
  // ---- 3. Fusion des créneaux collés ----
  // Un salarié qui enchaîne 10h-11h30 puis 11h30-14h (même site, même poste) reçoit un seul créneau 10h-14h,
  // si la fusion n'ajoute aucune infraction.
  let mergedCount = 0;
  for (const e of employees) {
    const c = ctx.get(e.id);
    for (let again = true; again;) {
      again = false;
      const mine = c.shifts.filter((x) => x.site_id === siteId && !x.published && dateOf(x.start) >= week && dateOf(x.start) <= weekEnd);
      for (const a of mine) {
        const b = mine.find((x) => x.id !== a.id && x.start === a.end && (x.position_id ?? null) === (a.position_id ?? null));
        if (!b) continue;
        const dur = toMin(b.end) - toMin(a.start);
        const m = { ...a, end: b.end, break_minutes: Math.max((a.break_minutes || 0) + (b.break_minutes || 0), breakFor(dur)) };
        const before = errCount(c);
        const saved = c.shifts;
        c.shifts = saved.filter((x) => x.id !== a.id && x.id !== b.id).concat(m).sort((x, y) => toMin(x.start) - toMin(y.start));
        if (errCount(c) > before) { c.shifts = saved; continue; }
        db.prepare("UPDATE shifts SET end = ?, break_minutes = ?, updated_at = datetime('now') WHERE id = ?").run(m.end, m.break_minutes, a.id);
        db.prepare('DELETE FROM shifts WHERE id = ?').run(b.id);
        mergedCount++;
        again = true;
        break;
      }
    }
  }
  return { created: Math.max(0, created.length + preferred.length - mergedCount), preferred: preferred.length, extended: extended.size + mergedCount, unfilled };
}

export { weekday };
