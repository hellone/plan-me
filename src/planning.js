import { checkUser, unavailableFor, availableFor } from './rules.js';
import { getRules } from './db.js';
import { addDays, dateOf, slot, toMin, weekday, workMin } from './util.js';

export function userContext(db, userId, from, to) {
  const user = db.prepare('SELECT id, contract_hours FROM users WHERE id = ?').get(userId);
  const shifts = db.prepare(`SELECT id, site_id, user_id, position_id, start, end, break_minutes FROM shifts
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
    if (!c.user) continue;
    for (const a of checkUser(c.shifts, { rules, contractHours: c.user.contract_hours, leaves: c.leaves, availabilities: c.availabilities, from, to })) {
      out.push({ ...a, user_id: uid });
    }
  }
  return out;
}

// Un créneau couvre un besoin s'il est sur le même poste et englobe la plage horaire.
function covers(shift, need, date) {
  const s = slot(date, need.start_time, need.end_time);
  return (need.position_id == null || shift.position_id === need.position_id)
    && toMin(shift.start) <= toMin(s.start) && toMin(shift.end) >= toMin(s.end);
}

export function coverage(db, siteId, week) {
  const needs = db.prepare('SELECT * FROM needs WHERE site_id = ? ORDER BY weekday, start_time').all(siteId);
  const shifts = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ? AND user_id IS NOT NULL')
    .all(siteId, week, addDays(week, 7));
  return needs.map((n) => {
    const date = addDays(week, n.weekday);
    const covered = shifts.filter((s) => dateOf(s.start) === date && covers(s, n, date)).length;
    return { need_id: n.id, date, position_id: n.position_id, start_time: n.start_time, end_time: n.end_time, required: n.count, covered };
  });
}

/**
 * Génère automatiquement les créneaux manquants d'une semaine à partir des besoins,
 * en affectant les salariés compatibles (site, poste, congés, indisponibilités, règles légales).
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
  const siteShifts = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ?').all(siteId, week, addDays(week, 7));
  const insert = db.prepare(`INSERT INTO shifts (site_id, user_id, position_id, start, end, break_minutes, note, published)
    VALUES (?, ?, ?, ?, ?, ?, '', 0)`);

  const created = [];
  const unfilled = [];
  let tmpId = -1;
  const errCount = (c, extra) => checkUser(extra ? [...c.shifts, extra] : c.shifts, {
    rules, contractHours: c.user.contract_hours, leaves: c.leaves, availabilities: c.availabilities, from: week, to: weekEnd,
  }).filter((a) => a.severity === 'error').length;
  const baseErrors = new Map([...ctx].map(([id, c]) => [id, errCount(c)]));

  // Traitement chronologique des besoins
  const ordered = [...needs].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
  for (const n of ordered) {
    const date = addDays(week, n.weekday);
    const s = slot(date, n.start_time, n.end_time);
    let missing = n.count - siteShifts.filter((x) => x.user_id && dateOf(x.start) === date && covers(x, n, date)).length;
    while (missing > 0) {
      const cand = { id: tmpId--, site_id: siteId, position_id: n.position_id, start: s.start, end: s.end, break_minutes: n.break_minutes || 0 };
      let best = null;
      for (const e of employees) {
        if (n.position_id != null && !posOf.get(e.id)?.has(n.position_id)) continue;
        const c = ctx.get(e.id);
        if (unavailableFor(c.availabilities, cand)) continue;
        if (errCount(c, cand) > baseErrors.get(e.id)) continue;
        const planned = c.shifts.filter((x) => dateOf(x.start) >= week && dateOf(x.start) <= weekEnd).reduce((t, x) => t + workMin(x), 0);
        const remaining = e.contract_hours * 60 - planned;
        // score : volontaire déclaré > heures restantes au contrat > peu d'heures planifiées
        const score = (availableFor(c.availabilities, cand) ? 100000 : 0) + remaining * 10 - planned / 100;
        if (remaining - workMin(cand) < -600) continue; // évite de dépasser le contrat de plus de 10h
        if (!best || score > best.score) best = { e, c, score };
      }
      if (!best) {
        unfilled.push({ need_id: n.id, date, start_time: n.start_time, end_time: n.end_time, position_id: n.position_id, missing });
        break;
      }
      const r = insert.run(siteId, best.e.id, n.position_id, s.start, s.end, n.break_minutes || 0);
      const real = { ...cand, id: Number(r.lastInsertRowid), user_id: best.e.id };
      best.c.shifts.push(real);
      best.c.shifts.sort((a, b) => toMin(a.start) - toMin(b.start));
      baseErrors.set(best.e.id, errCount(best.c));
      siteShifts.push(real);
      created.push(real);
      missing--;
    }
  }
  return { created: created.length, unfilled };
}

export { weekday };
