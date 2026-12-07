import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb, getRules, setSetting, getSetting, tx, DEFAULT_RULES } from './db.js';
import {
  hashPassword, verifyPassword, createSession, parseCookies, sessionCookie, randomToken,
  tooManyAttempts, recordFailure, clearFailures,
} from './auth.js';
import { alertsForUsers, coverage, generate } from './planning.js';
import { addDays, dateOf, timeOf, isDate, isTime, fromMin, mondayOf, slot, toMin, weekday, workMin } from './util.js';
import { seedDemo } from './seed.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp({
  dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'planning.db'),
  secureCookies = process.env.COOKIE_SECURE === 'true',
  basePath = process.env.BASE_PATH || '',
} = {}) {
  // Sous-chemin optionnel (ex. BASE_PATH=/planning pour servir sur mondomaine.fr/planning)
  const BASE = basePath ? '/' + basePath.replace(/^\/+|\/+$/g, '') : '';
  const cookiePath = BASE || '/';
  const db = openDb(dbFile);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === 'true');
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });

  // ---------- Temps réel (Server-Sent Events) ----------
  const clients = new Set();
  const broadcast = (data) => {
    const msg = `data: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000).unref();

  // ---------- Helpers ----------
  class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  const fail = (status, msg) => { throw new HttpError(status, msg); };
  const wrap = (fn) => (req, res, next) => {
    try {
      const r = fn(req, res);
      if (r !== undefined && !res.headersSent) res.json(r);
    } catch (e) { next(e); }
  };
  const int = (v) => (v === null || v === undefined || v === '' ? null : Number.parseInt(v, 10));

  const isManager = (u) => u.role === 'admin' || u.role === 'manager';
  const userSiteIds = (uid) => db.prepare('SELECT site_id FROM user_sites WHERE user_id = ?').all(uid).map((r) => r.site_id);
  const managedSiteIds = (u) => (u.role === 'admin'
    ? db.prepare('SELECT id FROM sites').all().map((r) => r.id)
    : u.role === 'manager' ? userSiteIds(u.id) : []);
  const canManageSite = (u, siteId) => managedSiteIds(u).includes(Number(siteId));
  const canManageUser = (u, targetId) => {
    if (u.role === 'admin') return true;
    if (u.role !== 'manager') return false;
    const mine = new Set(managedSiteIds(u));
    const theirs = userSiteIds(targetId);
    return theirs.length === 0 || theirs.some((s) => mine.has(s));
  };
  const requireManager = (req) => { if (!isManager(req.user)) fail(403, 'Réservé aux managers.'); };
  const requireAdmin = (req) => { if (req.user.role !== 'admin') fail(403, 'Réservé aux administrateurs.'); };
  const requireSite = (req, siteId) => { if (!canManageSite(req.user, siteId)) fail(403, 'Site non autorisé.'); };

  const publicUser = (u) => ({
    id: u.id, name: u.name, email: u.email, role: u.role, contract_hours: u.contract_hours, color: u.color, exempt: !!u.exempt,
    phone: u.phone, active: !!u.active,
    site_ids: userSiteIds(u.id),
    position_ids: db.prepare('SELECT position_id FROM user_positions WHERE user_id = ?').all(u.id).map((r) => r.position_id),
  });

  const weekParam = (v) => {
    if (!isDate(v)) fail(400, 'Semaine invalide.');
    return mondayOf(v);
  };

  // ---------- Auth ----------
  app.use((req, res, next) => {
    const sid = parseCookies(req.headers.cookie).sid;
    if (sid) {
      const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`).get(sid, Date.now());
      if (row) req.user = row;
    }
    next();
  });

  // Protection CSRF : les requêtes qui modifient doivent venir de l'application (en-tête personnalisé)
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('X-Requested-With') !== 'planning') {
      return res.status(403).json({ error: 'Requête refusée.' });
    }
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.get('/api/setup-status', wrap(() => ({
    needsSetup: db.prepare('SELECT COUNT(*) n FROM users').get().n === 0,
    orgName: getSetting(db, 'orgName', 'plan-me'),
  })));

  app.post('/api/setup', wrap((req, res) => {
    if (db.prepare('SELECT COUNT(*) n FROM users').get().n > 0) fail(400, 'Déjà configuré.');
    const { name, email, password, orgName, demo } = req.body || {};
    if (!name || !email || !password || password.length < 8) fail(400, 'Nom, e-mail et mot de passe (8 caractères min.) requis.');
    const id = tx(db, () => {
      setSetting(db, 'orgName', orgName || 'plan-me');
      const r = db.prepare('INSERT INTO users (name, email, password_hash, role, ical_token) VALUES (?, ?, ?, ?, ?)')
        .run(name, email, hashPassword(password), 'admin', randomToken(18));
      const uid = Number(r.lastInsertRowid);
      if (demo) seedDemo(db, uid);
      return uid;
    });
    res.setHeader('Set-Cookie', sessionCookie(createSession(db, id), secureCookies, undefined, cookiePath));
    return { ok: true };
  }));

  app.post('/api/login', wrap((req, res) => {
    const ip = req.ip;
    if (tooManyAttempts(ip)) fail(429, 'Trop de tentatives. Réessayez dans 15 minutes.');
    const { email, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(String(email || ''));
    if (!u || !verifyPassword(String(password || ''), u.password_hash)) {
      recordFailure(ip);
      fail(401, 'Identifiants incorrects.');
    }
    clearFailures(ip);
    res.setHeader('Set-Cookie', sessionCookie(createSession(db, u.id), secureCookies, undefined, cookiePath));
    return { ok: true };
  }));

  app.post('/api/logout', wrap((req, res) => {
    const sid = parseCookies(req.headers.cookie).sid;
    if (sid) db.prepare('DELETE FROM sessions WHERE token = ?').run(sid);
    res.setHeader('Set-Cookie', sessionCookie('', secureCookies, 0, cookiePath));
    return { ok: true };
  }));

  // Flux iCal personnel (abonnement depuis Google Agenda, Apple Calendrier, Outlook…)
  app.get('/ical/:token.ics', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE ical_token = ? AND active = 1').get(req.params.token);
    if (!u) return res.status(404).end();
    const rows = db.prepare(`SELECT s.*, si.name site_name, p.name position_name FROM shifts s
      JOIN sites si ON si.id = s.site_id LEFT JOIN positions p ON p.id = s.position_id
      WHERE s.user_id = ? AND s.published = 1 AND s.start >= ? ORDER BY s.start`).all(u.id, addDays(new Date().toISOString().slice(0, 10), -60));
    const tz = process.env.TZ || 'Europe/Paris';
    const fmt = (dt) => dt.replace(/[-:]/g, '') + '00';
    const esc = (s) => String(s || '').replace(/[\\;,]/g, (m) => '\\' + m).replace(/\n/g, '\\n');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//plan-me//FR', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:Planning ${esc(u.name)}`];
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    for (const s of rows) {
      lines.push('BEGIN:VEVENT', `UID:shift-${s.id}@plan-me`, `DTSTAMP:${stamp}`,
        `DTSTART;TZID=${tz}:${fmt(s.start)}`, `DTEND;TZID=${tz}:${fmt(s.end)}`,
        `SUMMARY:${esc((s.position_name || 'Service') + ' – ' + s.site_name)}`,
        `DESCRIPTION:${esc((s.break_minutes ? `Pause ${s.break_minutes} min. ` : '') + (s.note || ''))}`, 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.send(lines.join('\r\n'));
  });

  // Tout ce qui suit nécessite d'être connecté
  app.use('/api', (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Non connecté.' });
    next();
  });

  app.get('/api/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': ok\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
  });

  app.get('/api/me', wrap((req) => ({
    user: { ...publicUser(req.user), ical_token: req.user.ical_token },
    managed_site_ids: managedSiteIds(req.user),
    orgName: getSetting(db, 'orgName', 'plan-me'),
  })));

  app.post('/api/me/password', wrap((req) => {
    const { current, password } = req.body || {};
    if (!verifyPassword(String(current || ''), req.user.password_hash)) fail(400, 'Mot de passe actuel incorrect.');
    if (!password || password.length < 8) fail(400, '8 caractères minimum.');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), req.user.id);
    return { ok: true };
  }));

  app.post('/api/me/ical-reset', wrap((req) => {
    const t = randomToken(18);
    db.prepare('UPDATE users SET ical_token = ? WHERE id = ?').run(t, req.user.id);
    return { ical_token: t };
  }));

  // Données de référence
  app.get('/api/bootstrap', wrap((req) => {
    const sites = db.prepare('SELECT * FROM sites ORDER BY name').all();
    const positions = db.prepare('SELECT * FROM positions ORDER BY name').all();
    let users;
    if (req.user.role === 'admin') users = db.prepare('SELECT * FROM users ORDER BY name').all();
    else {
      const mySites = isManager(req.user) ? managedSiteIds(req.user) : userSiteIds(req.user.id);
      users = db.prepare('SELECT * FROM users ORDER BY name').all()
        .filter((u) => u.id === req.user.id || userSiteIds(u.id).some((s) => mySites.includes(s)) || (isManager(req.user) && userSiteIds(u.id).length === 0));
    }
    const full = isManager(req.user);
    return {
      sites, positions,
      users: users.map((u) => (full ? publicUser(u) : { id: u.id, name: u.name, color: u.color, active: !!u.active, site_ids: userSiteIds(u.id) })),
      rules: getRules(db),
    };
  }));

  // ---------- Sites & postes ----------
  app.post('/api/sites', wrap((req) => {
    requireAdmin(req);
    const { name, address = '' } = req.body || {};
    if (!name) fail(400, 'Nom requis.');
    const r = db.prepare('INSERT INTO sites (name, address) VALUES (?, ?)').run(name, address);
    broadcast({ type: 'ref' });
    return { id: Number(r.lastInsertRowid) };
  }));
  app.put('/api/sites/:id', wrap((req) => {
    requireAdmin(req);
    const { name, address = '' } = req.body || {};
    if (!name) fail(400, 'Nom requis.');
    db.prepare('UPDATE sites SET name = ?, address = ? WHERE id = ?').run(name, address, req.params.id);
    broadcast({ type: 'ref' });
    return { ok: true };
  }));
  app.delete('/api/sites/:id', wrap((req) => {
    requireAdmin(req);
    db.prepare('DELETE FROM sites WHERE id = ?').run(req.params.id);
    broadcast({ type: 'ref' });
    return { ok: true };
  }));
  app.post('/api/positions', wrap((req) => {
    requireManager(req);
    const { name, color = '#22a06b' } = req.body || {};
    if (!name) fail(400, 'Nom requis.');
    const r = db.prepare('INSERT INTO positions (name, color) VALUES (?, ?)').run(name, color);
    broadcast({ type: 'ref' });
    return { id: Number(r.lastInsertRowid) };
  }));
  app.put('/api/positions/:id', wrap((req) => {
    requireManager(req);
    const { name, color = '#22a06b' } = req.body || {};
    if (!name) fail(400, 'Nom requis.');
    db.prepare('UPDATE positions SET name = ?, color = ? WHERE id = ?').run(name, color, req.params.id);
    broadcast({ type: 'ref' });
    return { ok: true };
  }));
  app.delete('/api/positions/:id', wrap((req) => {
    requireAdmin(req);
    db.prepare('DELETE FROM positions WHERE id = ?').run(req.params.id);
    broadcast({ type: 'ref' });
    return { ok: true };
  }));

  // ---------- Salariés ----------
  const saveUserLinks = (req, uid, site_ids, position_ids) => {
    if (Array.isArray(site_ids)) {
      const allowed = new Set(managedSiteIds(req.user));
      const current = userSiteIds(uid);
      // un manager ne peut modifier que les rattachements à ses propres sites
      const keep = current.filter((s) => !allowed.has(s));
      const wanted = site_ids.map(Number).filter((s) => allowed.has(s));
      db.prepare('DELETE FROM user_sites WHERE user_id = ?').run(uid);
      const ins = db.prepare('INSERT OR IGNORE INTO user_sites (user_id, site_id) VALUES (?, ?)');
      for (const s of [...keep, ...wanted]) ins.run(uid, s);
    }
    if (Array.isArray(position_ids)) {
      db.prepare('DELETE FROM user_positions WHERE user_id = ?').run(uid);
      const ins = db.prepare('INSERT OR IGNORE INTO user_positions (user_id, position_id) VALUES (?, ?)');
      for (const p of position_ids) ins.run(uid, Number(p));
    }
  };
  const checkRole = (req, role) => {
    if (!['admin', 'manager', 'employee'].includes(role)) fail(400, 'Rôle invalide.');
    if (role !== 'employee' && req.user.role !== 'admin') fail(403, 'Seul un administrateur peut nommer un manager ou un admin.');
  };

  app.post('/api/users', wrap((req) => {
    requireManager(req);
    const { name, email, password, role = 'employee', contract_hours = 35, color = '#4f7cff', phone = '', site_ids = [], position_ids = [], exempt = false } = req.body || {};
    if (!name || !email) fail(400, 'Nom et e-mail requis.');
    if (!password || password.length < 8) fail(400, 'Mot de passe initial de 8 caractères minimum.');
    checkRole(req, role);
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) fail(400, 'E-mail déjà utilisé.');
    const id = tx(db, () => {
      const r = db.prepare(`INSERT INTO users (name, email, password_hash, role, contract_hours, color, phone, ical_token, exempt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, email, hashPassword(password), role, Number(contract_hours) || 0, color, phone, randomToken(18), exempt ? 1 : 0);
      const uid = Number(r.lastInsertRowid);
      saveUserLinks(req, uid, site_ids, position_ids);
      return uid;
    });
    broadcast({ type: 'ref' });
    return { id };
  }));

  app.put('/api/users/:id', wrap((req) => {
    requireManager(req);
    const uid = Number(req.params.id);
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!u) fail(404, 'Introuvable.');
    if (!canManageUser(req.user, uid) || (u.role === 'admin' && req.user.role !== 'admin')) fail(403, 'Non autorisé.');
    const b = req.body || {};
    const role = b.role ?? u.role;
    if (role !== u.role) checkRole(req, role);
    if (uid === req.user.id && role !== u.role) fail(400, 'Vous ne pouvez pas changer votre propre rôle.');
    if (b.email && b.email !== u.email && db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(b.email, uid)) fail(400, 'E-mail déjà utilisé.');
    tx(db, () => {
      db.prepare(`UPDATE users SET name = ?, email = ?, role = ?, contract_hours = ?, color = ?, phone = ?, active = ?, exempt = ? WHERE id = ?`)
        .run(b.name ?? u.name, b.email ?? u.email, role, Number(b.contract_hours ?? u.contract_hours) || 0, b.color ?? u.color,
          b.phone ?? u.phone, b.active === undefined ? u.active : (b.active ? 1 : 0), b.exempt === undefined ? u.exempt : (b.exempt ? 1 : 0), uid);
      if (b.password) {
        if (b.password.length < 8) fail(400, 'Mot de passe de 8 caractères minimum.');
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(b.password), uid);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      }
      if (b.active === false) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
      saveUserLinks(req, uid, b.site_ids, b.position_ids);
    });
    broadcast({ type: 'ref' });
    return { ok: true };
  }));

  app.delete('/api/users/:id', wrap((req) => {
    requireAdmin(req);
    if (Number(req.params.id) === req.user.id) fail(400, 'Impossible de supprimer votre propre compte.');
    db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
    broadcast({ type: 'ref' });
    return { ok: true };
  }));

  // ---------- Planning ----------
  const enrichShift = (s) => ({ ...s, published: !!s.published, date: dateOf(s.start), start_time: timeOf(s.start), end_time: timeOf(s.end) });

  const planningPayload = (siteId, week) => {
    const end = addDays(week, 7);
    const shifts = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ? ORDER BY start').all(siteId, week, end);
    const staff = db.prepare(`SELECT u.id FROM users u JOIN user_sites us ON us.user_id = u.id WHERE us.site_id = ? AND u.active = 1`).all(siteId).map((r) => r.id);
    const userIds = [...new Set([...staff, ...shifts.map((s) => s.user_id).filter(Boolean)])];
    const ph = userIds.map(() => '?').join(',') || 'NULL';
    const otherShifts = db.prepare(`SELECT s.id, s.user_id, s.site_id, s.start, s.end, s.break_minutes, si.name site_name FROM shifts s JOIN sites si ON si.id = s.site_id
      WHERE s.user_id IN (${ph}) AND s.site_id <> ? AND s.start >= ? AND s.start < ?`).all(...userIds, siteId, week, end);
    const leaves = db.prepare(`SELECT * FROM leaves WHERE user_id IN (${ph}) AND status <> 'refused' AND end_date >= ? AND start_date < ?`).all(...userIds, week, end);
    const availabilities = db.prepare(`SELECT * FROM availabilities WHERE user_id IN (${ph})`).all(...userIds);
    const preferences = db.prepare(`SELECT * FROM preferences WHERE user_id IN (${ph}) AND (site_id IS NULL OR site_id = ?)`).all(...userIds, siteId);
    return {
      week, site_id: siteId, staff: userIds,
      shifts: shifts.map(enrichShift),
      other_shifts: otherShifts.map(enrichShift),
      leaves, availabilities, preferences,
      alerts: alertsForUsers(db, userIds, week, addDays(week, 6)),
      coverage: coverage(db, siteId, week),
    };
  };

  app.get('/api/planning', wrap((req) => {
    requireManager(req);
    const siteId = int(req.query.site);
    requireSite(req, siteId);
    return planningPayload(siteId, weekParam(req.query.week));
  }));

  const validateShift = (b, existing = {}) => {
    const site_id = int(b.site_id ?? existing.site_id);
    const date = b.date ?? (existing.start && dateOf(existing.start));
    const start_time = b.start_time ?? (existing.start && timeOf(existing.start));
    const end_time = b.end_time ?? (existing.end && timeOf(existing.end));
    if (!site_id || !isDate(date) || !isTime(start_time) || !isTime(end_time)) fail(400, 'Site, date et horaires requis.');
    if (start_time === end_time) fail(400, 'Horaires identiques.');
    const { start, end } = slot(date, start_time, end_time);
    const user_id = b.user_id === undefined ? existing.user_id ?? null : int(b.user_id);
    const position_id = b.position_id === undefined ? existing.position_id ?? null : int(b.position_id);
    const break_minutes = Math.max(0, int(b.break_minutes ?? existing.break_minutes ?? 0) || 0);
    if (break_minutes >= toMin(end) - toMin(start)) fail(400, 'Pause plus longue que le créneau.');
    return { site_id, user_id, position_id, start, end, break_minutes, note: String(b.note ?? existing.note ?? '').slice(0, 500) };
  };

  const changed = (siteIds, userIds, week) => {
    broadcast({ type: 'planning', site_ids: [...new Set(siteIds)], week });
  };

  app.post('/api/shifts', wrap((req) => {
    requireManager(req);
    const s = validateShift(req.body || {});
    requireSite(req, s.site_id);
    const r = db.prepare(`INSERT INTO shifts (site_id, user_id, position_id, start, end, break_minutes, note, published)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0)`).run(s.site_id, s.user_id, s.position_id, s.start, s.end, s.break_minutes, s.note);
    changed([s.site_id], [s.user_id], mondayOf(dateOf(s.start)));
    return { id: Number(r.lastInsertRowid) };
  }));

  app.put('/api/shifts/:id', wrap((req) => {
    requireManager(req);
    const ex = db.prepare('SELECT * FROM shifts WHERE id = ?').get(req.params.id);
    if (!ex) fail(404, 'Créneau introuvable.');
    requireSite(req, ex.site_id);
    const s = validateShift(req.body || {}, ex);
    requireSite(req, s.site_id);
    const same = ex.start === s.start && ex.end === s.end && ex.user_id === s.user_id && ex.position_id === s.position_id && ex.break_minutes === s.break_minutes && ex.site_id === s.site_id;
    db.prepare(`UPDATE shifts SET site_id = ?, user_id = ?, position_id = ?, start = ?, end = ?, break_minutes = ?, note = ?,
      published = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(s.site_id, s.user_id, s.position_id, s.start, s.end, s.break_minutes, s.note, same ? ex.published : 0, ex.id);
    changed([ex.site_id, s.site_id], [ex.user_id, s.user_id], mondayOf(dateOf(s.start)));
    return { ok: true };
  }));

  app.delete('/api/shifts/:id', wrap((req) => {
    requireManager(req);
    const ex = db.prepare('SELECT * FROM shifts WHERE id = ?').get(req.params.id);
    if (!ex) fail(404, 'Créneau introuvable.');
    requireSite(req, ex.site_id);
    db.prepare('DELETE FROM shifts WHERE id = ?').run(ex.id);
    changed([ex.site_id], [ex.user_id], mondayOf(dateOf(ex.start)));
    return { ok: true };
  }));

  app.post('/api/planning/publish', wrap((req) => {
    requireManager(req);
    const siteId = int(req.body.site_id);
    requireSite(req, siteId);
    const week = weekParam(req.body.week);
    const r = db.prepare('UPDATE shifts SET published = 1 WHERE site_id = ? AND start >= ? AND start < ? AND published = 0').run(siteId, week, addDays(week, 7));
    changed([siteId], [], week);
    return { published: Number(r.changes) };
  }));

  app.post('/api/planning/clear', wrap((req) => {
    requireManager(req);
    const siteId = int(req.body.site_id);
    requireSite(req, siteId);
    const week = weekParam(req.body.week);
    const r = db.prepare(`DELETE FROM shifts WHERE site_id = ? AND start >= ? AND start < ? ${req.body.onlyDrafts ? 'AND published = 0' : ''}`).run(siteId, week, addDays(week, 7));
    changed([siteId], [], week);
    return { deleted: Number(r.changes) };
  }));

  app.post('/api/planning/copy-week', wrap((req) => {
    requireManager(req);
    const siteId = int(req.body.site_id);
    requireSite(req, siteId);
    const from = weekParam(req.body.from);
    const to = weekParam(req.body.to);
    const src = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ?').all(siteId, from, addDays(from, 7));
    const delta = (toMin(to) - toMin(from));
    const ins = db.prepare(`INSERT INTO shifts (site_id, user_id, position_id, start, end, break_minutes, note, published) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
    tx(db, () => {
      for (const s of src) {
        ins.run(siteId, s.user_id, s.position_id, fromMin(toMin(s.start) + delta), fromMin(toMin(s.end) + delta), s.break_minutes, s.note);
      }
    });
    changed([siteId], [], to);
    return { copied: src.length };
  }));

  app.post('/api/planning/generate', wrap((req) => {
    requireManager(req);
    const siteId = int(req.body.site_id);
    requireSite(req, siteId);
    const week = weekParam(req.body.week);
    const r = tx(db, () => generate(db, siteId, week, { replaceDrafts: !!req.body.replaceDrafts }));
    changed([siteId], [], week);
    return r;
  }));

  app.get('/api/planning/export.csv', (req, res, next) => {
    try {
      requireManager(req);
      const siteId = int(req.query.site);
      requireSite(req, siteId);
      const week = weekParam(req.query.week);
      const rows = db.prepare(`SELECT s.*, u.name user_name, p.name position_name FROM shifts s LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN positions p ON p.id = s.position_id WHERE s.site_id = ? AND s.start >= ? AND s.start < ? ORDER BY u.name, s.start`).all(siteId, week, addDays(week, 7));
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [['Salarié', 'Date', 'Début', 'Fin', 'Pause (min)', 'Heures travaillées', 'Poste', 'Publié', 'Note'].map(q).join(';')];
      for (const s of rows) {
        lines.push([s.user_name || 'À pourvoir', dateOf(s.start), timeOf(s.start), timeOf(s.end), s.break_minutes,
          (workMin(s) / 60).toFixed(2).replace('.', ','), s.position_name || '', s.published ? 'oui' : 'non', s.note].map(q).join(';'));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="planning-${week}.csv"`);
      res.send('﻿' + lines.join('\r\n'));
    } catch (e) { next(e); }
  });

  // ---------- Modèles de semaine ----------
  app.get('/api/templates', wrap((req) => {
    requireManager(req);
    const sites = managedSiteIds(req.user);
    return db.prepare('SELECT id, name, site_id, data, created_at FROM templates ORDER BY name').all()
      .filter((t) => t.site_id == null || sites.includes(t.site_id))
      .map((t) => ({ ...t, count: JSON.parse(t.data).length, data: undefined }));
  }));

  app.post('/api/templates', wrap((req) => {
    requireManager(req);
    const siteId = int(req.body.site_id);
    requireSite(req, siteId);
    const week = weekParam(req.body.week);
    if (!req.body.name) fail(400, 'Nom requis.');
    const shifts = db.prepare('SELECT * FROM shifts WHERE site_id = ? AND start >= ? AND start < ?').all(siteId, week, addDays(week, 7));
    if (!shifts.length) fail(400, 'La semaine est vide.');
    const data = shifts.map((s) => ({
      weekday: weekday(dateOf(s.start)), start_time: timeOf(s.start), end_time: timeOf(s.end),
      break_minutes: s.break_minutes, position_id: s.position_id, user_id: s.user_id, note: s.note,
    }));
    const r = db.prepare('INSERT INTO templates (name, site_id, data) VALUES (?, ?, ?)').run(req.body.name, siteId, JSON.stringify(data));
    return { id: Number(r.lastInsertRowid), count: data.length };
  }));

  app.delete('/api/templates/:id', wrap((req) => {
    requireManager(req);
    const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
    if (!t) fail(404, 'Introuvable.');
    if (t.site_id) requireSite(req, t.site_id);
    db.prepare('DELETE FROM templates WHERE id = ?').run(t.id);
    return { ok: true };
  }));

  app.post('/api/templates/:id/apply', wrap((req) => {
    requireManager(req);
    const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
    if (!t) fail(404, 'Introuvable.');
    const siteId = int(req.body.site_id ?? t.site_id);
    requireSite(req, siteId);
    const week = weekParam(req.body.week);
    const withAssignees = req.body.withAssignees !== false;
    const ins = db.prepare(`INSERT INTO shifts (site_id, user_id, position_id, start, end, break_minutes, note, published) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`);
    const items = JSON.parse(t.data);
    tx(db, () => {
      for (const it of items) {
        const s = slot(addDays(week, it.weekday), it.start_time, it.end_time);
        ins.run(siteId, withAssignees ? it.user_id : null, it.position_id, s.start, s.end, it.break_minutes || 0, it.note || '');
      }
    });
    changed([siteId], [], week);
    return { applied: items.length };
  }));

  // ---------- Besoins ----------
  app.get('/api/needs', wrap((req) => {
    requireManager(req);
    const siteId = int(req.query.site);
    requireSite(req, siteId);
    return db.prepare('SELECT * FROM needs WHERE site_id = ? ORDER BY weekday, start_time').all(siteId);
  }));
  const validateNeed = (b) => {
    const n = {
      site_id: int(b.site_id), position_id: int(b.position_id), start_time: b.start_time, end_time: b.end_time,
      break_minutes: Math.max(0, int(b.break_minutes) || 0), count: Math.max(1, int(b.count) || 1),
    };
    const days = Array.isArray(b.weekdays) ? b.weekdays.map(Number) : [int(b.weekday)];
    if (!n.site_id || !isTime(n.start_time) || !isTime(n.end_time) || days.some((d) => !(d >= 0 && d <= 6))) fail(400, 'Champs invalides.');
    return { n, days };
  };
  app.post('/api/needs', wrap((req) => {
    requireManager(req);
    const { n, days } = validateNeed(req.body || {});
    requireSite(req, n.site_id);
    const ins = db.prepare('INSERT INTO needs (site_id, position_id, weekday, start_time, end_time, break_minutes, count) VALUES (?, ?, ?, ?, ?, ?, ?)');
    tx(db, () => { for (const d of days) ins.run(n.site_id, n.position_id, d, n.start_time, n.end_time, n.break_minutes, n.count); });
    changed([n.site_id], [], null);
    return { ok: true };
  }));
  app.put('/api/needs/:id', wrap((req) => {
    requireManager(req);
    const ex = db.prepare('SELECT * FROM needs WHERE id = ?').get(req.params.id);
    if (!ex) fail(404, 'Introuvable.');
    requireSite(req, ex.site_id);
    const { n, days } = validateNeed({ ...req.body, site_id: ex.site_id });
    db.prepare('UPDATE needs SET position_id = ?, weekday = ?, start_time = ?, end_time = ?, break_minutes = ?, count = ? WHERE id = ?')
      .run(n.position_id, days[0], n.start_time, n.end_time, n.break_minutes, n.count, ex.id);
    changed([ex.site_id], [], null);
    return { ok: true };
  }));
  app.delete('/api/needs/:id', wrap((req) => {
    requireManager(req);
    const ex = db.prepare('SELECT * FROM needs WHERE id = ?').get(req.params.id);
    if (!ex) fail(404, 'Introuvable.');
    requireSite(req, ex.site_id);
    db.prepare('DELETE FROM needs WHERE id = ?').run(ex.id);
    changed([ex.site_id], [], null);
    return { ok: true };
  }));

  // ---------- Espace salarié ----------
  app.get('/api/my/shifts', wrap((req) => {
    const from = isDate(req.query.from) ? req.query.from : new Date().toISOString().slice(0, 10);
    const to = isDate(req.query.to) ? req.query.to : addDays(from, 28);
    const rows = db.prepare(`SELECT s.*, si.name site_name, p.name position_name, p.color position_color FROM shifts s
      JOIN sites si ON si.id = s.site_id LEFT JOIN positions p ON p.id = s.position_id
      WHERE s.user_id = ? AND s.published = 1 AND s.start >= ? AND s.start < ? ORDER BY s.start`).all(req.user.id, from, addDays(to, 1));
    const leaves = db.prepare(`SELECT * FROM leaves WHERE user_id = ? AND status = 'approved' AND end_date >= ? AND start_date <= ?`).all(req.user.id, from, to);
    return { shifts: rows.map(enrichShift), leaves };
  }));

  // Planning publié de l'équipe (lecture seule) pour les sites de l'utilisateur
  app.get('/api/team-planning', wrap((req) => {
    const siteId = int(req.query.site);
    const allowed = isManager(req.user) ? managedSiteIds(req.user) : userSiteIds(req.user.id);
    if (!allowed.includes(siteId)) fail(403, 'Site non autorisé.');
    const week = weekParam(req.query.week);
    const rows = db.prepare(`SELECT s.id, s.user_id, s.position_id, s.start, s.end, s.break_minutes FROM shifts s
      WHERE s.site_id = ? AND s.published = 1 AND s.start >= ? AND s.start < ? ORDER BY s.start`).all(siteId, week, addDays(week, 7));
    return { week, shifts: rows.map(enrichShift) };
  }));

  // ---------- Disponibilités ----------
  app.get('/api/availabilities', wrap((req) => {
    const uid = int(req.query.user) || req.user.id;
    if (uid !== req.user.id && !canManageUser(req.user, uid)) fail(403, 'Non autorisé.');
    return db.prepare('SELECT * FROM availabilities WHERE user_id = ? ORDER BY date IS NOT NULL, weekday, date, start_time').all(uid);
  }));
  app.post('/api/availabilities', wrap((req) => {
    const b = req.body || {};
    const uid = int(b.user_id) || req.user.id;
    if (uid !== req.user.id && !canManageUser(req.user, uid)) fail(403, 'Non autorisé.');
    if (!['dispo', 'indispo'].includes(b.kind)) fail(400, 'Type invalide.');
    const start = b.start_time || '00:00';
    const end = b.end_time || '23:59';
    if (!isTime(start) || !isTime(end)) fail(400, 'Horaires invalides.');
    const days = b.date ? [null] : (Array.isArray(b.weekdays) ? b.weekdays.map(Number) : [int(b.weekday)]);
    if (b.date && !isDate(b.date)) fail(400, 'Date invalide.');
    if (!b.date && days.some((d) => !(d >= 0 && d <= 6))) fail(400, 'Jour invalide.');
    const ins = db.prepare('INSERT INTO availabilities (user_id, kind, weekday, date, start_time, end_time, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
    tx(db, () => { for (const d of days) ins.run(uid, b.kind, b.date ? null : d, b.date || null, start, end, String(b.note || '').slice(0, 200)); });
    broadcast({ type: 'planning', site_ids: userSiteIds(uid) });
    return { ok: true };
  }));
  app.delete('/api/availabilities/:id', wrap((req) => {
    const a = db.prepare('SELECT * FROM availabilities WHERE id = ?').get(req.params.id);
    if (!a) fail(404, 'Introuvable.');
    if (a.user_id !== req.user.id && !canManageUser(req.user, a.user_id)) fail(403, 'Non autorisé.');
    db.prepare('DELETE FROM availabilities WHERE id = ?').run(a.id);
    broadcast({ type: 'planning', site_ids: userSiteIds(a.user_id) });
    return { ok: true };
  }));

  // ---------- Préférences horaires ----------
  app.get('/api/preferences', wrap((req) => {
    const uid = int(req.query.user) || req.user.id;
    if (uid !== req.user.id && !canManageUser(req.user, uid)) fail(403, 'Non autorisé.');
    return db.prepare('SELECT * FROM preferences WHERE user_id = ? ORDER BY weekday, start_time').all(uid);
  }));
  app.post('/api/preferences', wrap((req) => {
    const b = req.body || {};
    const uid = int(b.user_id) || req.user.id;
    if (uid !== req.user.id && !canManageUser(req.user, uid)) fail(403, 'Non autorisé.');
    if (!isTime(b.start_time) || !isTime(b.end_time) || b.start_time === b.end_time) fail(400, 'Horaires invalides.');
    const days = Array.isArray(b.weekdays) ? b.weekdays.map(Number) : [int(b.weekday)];
    if (!days.length || days.some((d) => !(d >= 0 && d <= 6))) fail(400, 'Choisissez au moins un jour.');
    const siteId = int(b.site_id);
    if (siteId && !userSiteIds(uid).includes(siteId)) fail(400, 'Ce salarié ne travaille pas sur ce site.');
    const ins = db.prepare('INSERT INTO preferences (user_id, site_id, position_id, weekday, start_time, end_time, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
    tx(db, () => { for (const d of days) ins.run(uid, siteId, int(b.position_id), d, b.start_time, b.end_time, String(b.note || '').slice(0, 200)); });
    broadcast({ type: 'planning', site_ids: userSiteIds(uid) });
    return { ok: true };
  }));
  app.delete('/api/preferences/:id', wrap((req) => {
    const p = db.prepare('SELECT * FROM preferences WHERE id = ?').get(req.params.id);
    if (!p) fail(404, 'Introuvable.');
    if (p.user_id !== req.user.id && !canManageUser(req.user, p.user_id)) fail(403, 'Non autorisé.');
    db.prepare('DELETE FROM preferences WHERE id = ?').run(p.id);
    broadcast({ type: 'planning', site_ids: userSiteIds(p.user_id) });
    return { ok: true };
  }));

  // ---------- Congés / absences ----------
  const LEAVE_TYPES = ['Congés payés', 'RTT', 'Maladie', 'Sans solde', 'Événement familial', 'Formation', 'Autre'];
  app.get('/api/leaves', wrap((req) => {
    const rows = db.prepare(`SELECT l.*, u.name user_name FROM leaves l JOIN users u ON u.id = l.user_id
      ORDER BY l.status = 'pending' DESC, l.start_date DESC LIMIT 500`).all();
    return {
      types: LEAVE_TYPES,
      leaves: rows.filter((l) => l.user_id === req.user.id || canManageUser(req.user, l.user_id)),
    };
  }));
  app.post('/api/leaves', wrap((req) => {
    const b = req.body || {};
    const uid = int(b.user_id) || req.user.id;
    const forOther = uid !== req.user.id;
    if (forOther && !canManageUser(req.user, uid)) fail(403, 'Non autorisé.');
    if (!isDate(b.start_date) || !isDate(b.end_date) || b.end_date < b.start_date) fail(400, 'Dates invalides.');
    const type = LEAVE_TYPES.includes(b.type) ? b.type : 'Autre';
    const status = isManager(req.user) && (forOther || b.approve) ? 'approved' : 'pending';
    db.prepare('INSERT INTO leaves (user_id, type, start_date, end_date, comment, status, decided_by) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(uid, type, b.start_date, b.end_date, String(b.comment || '').slice(0, 500), status, status === 'approved' ? req.user.id : null);
    broadcast({ type: 'requests' });
    broadcast({ type: 'planning', site_ids: userSiteIds(uid) });
    return { ok: true, status };
  }));
  app.post('/api/leaves/:id/decide', wrap((req) => {
    requireManager(req);
    const l = db.prepare('SELECT * FROM leaves WHERE id = ?').get(req.params.id);
    if (!l) fail(404, 'Introuvable.');
    if (!canManageUser(req.user, l.user_id)) fail(403, 'Non autorisé.');
    const status = req.body.status === 'approved' ? 'approved' : 'refused';
    db.prepare('UPDATE leaves SET status = ?, decided_by = ? WHERE id = ?').run(status, req.user.id, l.id);
    broadcast({ type: 'requests' });
    broadcast({ type: 'planning', site_ids: userSiteIds(l.user_id) });
    return { ok: true };
  }));
  app.delete('/api/leaves/:id', wrap((req) => {
    const l = db.prepare('SELECT * FROM leaves WHERE id = ?').get(req.params.id);
    if (!l) fail(404, 'Introuvable.');
    const own = l.user_id === req.user.id && l.status === 'pending';
    if (!own && !canManageUser(req.user, l.user_id)) fail(403, 'Non autorisé.');
    db.prepare('DELETE FROM leaves WHERE id = ?').run(l.id);
    broadcast({ type: 'requests' });
    broadcast({ type: 'planning', site_ids: userSiteIds(l.user_id) });
    return { ok: true };
  }));

  // ---------- Échanges / cessions de créneaux ----------
  app.get('/api/swaps', wrap((req) => {
    const rows = db.prepare(`SELECT w.*, s.start, s.end, s.site_id, s.position_id, s.break_minutes, s.user_id shift_user_id,
        ru.name requester_name, tu.name target_name, ku.name taker_name, si.name site_name
      FROM swaps w JOIN shifts s ON s.id = w.shift_id JOIN users ru ON ru.id = w.requester_id
      LEFT JOIN users tu ON tu.id = w.target_user_id LEFT JOIN users ku ON ku.id = w.taker_id JOIN sites si ON si.id = s.site_id
      ORDER BY w.created_at DESC LIMIT 300`).all();
    const mySites = userSiteIds(req.user.id);
    return rows.filter((w) => w.requester_id === req.user.id || w.target_user_id === req.user.id || w.taker_id === req.user.id
      || (w.status === 'open' && !w.target_user_id && mySites.includes(w.site_id))
      || canManageSite(req.user, w.site_id))
      .map((w) => ({ ...w, date: dateOf(w.start), start_time: timeOf(w.start), end_time: timeOf(w.end) }));
  }));
  app.post('/api/swaps', wrap((req) => {
    const s = db.prepare('SELECT * FROM shifts WHERE id = ?').get(int(req.body.shift_id));
    if (!s || s.user_id !== req.user.id || !s.published) fail(400, 'Vous ne pouvez proposer que vos propres créneaux publiés.');
    if (s.start < new Date().toISOString().slice(0, 16)) fail(400, 'Ce créneau est déjà passé.');
    if (db.prepare("SELECT 1 FROM swaps WHERE shift_id = ? AND status IN ('open','accepted')").get(s.id)) fail(400, 'Une demande est déjà en cours pour ce créneau.');
    const target = int(req.body.target_user_id);
    if (target && !userSiteIds(target).includes(s.site_id)) fail(400, 'Ce collègue ne travaille pas sur ce site.');
    db.prepare('INSERT INTO swaps (shift_id, requester_id, target_user_id, message) VALUES (?, ?, ?, ?)')
      .run(s.id, req.user.id, target, String(req.body.message || '').slice(0, 300));
    broadcast({ type: 'requests' });
    return { ok: true };
  }));
  app.post('/api/swaps/:id/accept', wrap((req) => {
    const w = db.prepare('SELECT w.*, s.site_id, s.start, s.end, s.break_minutes, s.user_id shift_user_id FROM swaps w JOIN shifts s ON s.id = w.shift_id WHERE w.id = ?').get(req.params.id);
    if (!w || w.status !== 'open') fail(400, 'Demande non disponible.');
    if (w.requester_id === req.user.id) fail(400, 'Vous êtes à l\'origine de cette demande.');
    if (w.target_user_id ? w.target_user_id !== req.user.id : !userSiteIds(req.user.id).includes(w.site_id)) fail(403, 'Non autorisé.');
    db.prepare("UPDATE swaps SET status = 'accepted', taker_id = ? WHERE id = ?").run(req.user.id, w.id);
    broadcast({ type: 'requests' });
    return { ok: true };
  }));
  app.post('/api/swaps/:id/decide', wrap((req) => {
    requireManager(req);
    const w = db.prepare('SELECT w.*, s.site_id, s.start, s.user_id shift_user_id FROM swaps w JOIN shifts s ON s.id = w.shift_id WHERE w.id = ?').get(req.params.id);
    if (!w) fail(404, 'Introuvable.');
    requireSite(req, w.site_id);
    if (req.body.status === 'approved') {
      if (w.status !== 'accepted' || !w.taker_id) fail(400, 'Aucun collègue n\'a encore accepté.');
      tx(db, () => {
        db.prepare("UPDATE shifts SET user_id = ?, updated_at = datetime('now') WHERE id = ?").run(w.taker_id, w.shift_id);
        db.prepare("UPDATE swaps SET status = 'approved' WHERE id = ?").run(w.id);
      });
      changed([w.site_id], [], mondayOf(dateOf(w.start)));
    } else {
      db.prepare("UPDATE swaps SET status = 'refused' WHERE id = ?").run(w.id);
    }
    broadcast({ type: 'requests' });
    return { ok: true };
  }));
  app.post('/api/swaps/:id/cancel', wrap((req) => {
    const w = db.prepare('SELECT * FROM swaps WHERE id = ?').get(req.params.id);
    if (!w || w.requester_id !== req.user.id || !['open', 'accepted'].includes(w.status)) fail(400, 'Impossible d\'annuler.');
    db.prepare("UPDATE swaps SET status = 'cancelled' WHERE id = ?").run(w.id);
    broadcast({ type: 'requests' });
    return { ok: true };
  }));

  // Aperçu des alertes si un salarié reprend un créneau
  app.get('/api/swaps/:id/preview', wrap((req) => {
    requireManager(req);
    const w = db.prepare('SELECT w.*, s.* , w.id swap_id FROM swaps w JOIN shifts s ON s.id = w.shift_id WHERE w.id = ?').get(req.params.id);
    if (!w || !w.taker_id) return { alerts: [] };
    const week = mondayOf(dateOf(w.start));
    let alerts = [];
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE shifts SET user_id = ? WHERE id = ?').run(w.taker_id, w.shift_id);
      alerts = alertsForUsers(db, [w.taker_id], week, addDays(week, 6)).filter((a) => a.shift_ids.includes(w.shift_id));
    } finally {
      db.exec('ROLLBACK');
    }
    return { alerts };
  }));

  // Compteurs pour les badges
  app.get('/api/counters', wrap((req) => {
    const leaves = db.prepare("SELECT user_id FROM leaves WHERE status = 'pending'").all().filter((l) => canManageUser(req.user, l.user_id) && isManager(req.user)).length;
    const swaps = db.prepare("SELECT w.*, s.site_id FROM swaps w JOIN shifts s ON s.id = w.shift_id WHERE w.status IN ('open','accepted')").all();
    const mySites = userSiteIds(req.user.id);
    const n = swaps.filter((w) => (isManager(req.user) && w.status === 'accepted' && canManageSite(req.user, w.site_id))
      || (w.status === 'open' && w.requester_id !== req.user.id && (w.target_user_id === req.user.id || (!w.target_user_id && mySites.includes(w.site_id))))).length;
    return { requests: leaves + n };
  }));

  // ---------- Paramètres ----------
  app.get('/api/settings', wrap(() => ({ rules: getRules(db), defaults: DEFAULT_RULES, orgName: getSetting(db, 'orgName', 'plan-me') })));
  app.put('/api/settings', wrap((req) => {
    requireAdmin(req);
    const b = req.body || {};
    if (b.rules) {
      const r = {};
      for (const k of Object.keys(DEFAULT_RULES)) {
        if (b.rules[k] === undefined) continue;
        r[k] = typeof DEFAULT_RULES[k] === 'boolean' ? !!b.rules[k] : Number(b.rules[k]);
        if (typeof r[k] === 'number' && !(r[k] >= 0)) fail(400, `Valeur invalide pour ${k}.`);
      }
      setSetting(db, 'rules', r);
    }
    if (b.orgName) setSetting(db, 'orgName', String(b.orgName).slice(0, 80));
    broadcast({ type: 'ref' });
    return { ok: true };
  }));

  // ---------- Fichiers statiques ----------
  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
    .replace('<head>', `<head>\n  <base href="${BASE}/">`);
  const sendIndex = (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(indexHtml); };
  app.get('/', sendIndex);
  app.get('/index.html', sendIndex);
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api\/|ical\/).*/, sendIndex);

  app.use('/api', (req, res) => res.status(404).json({ error: 'Route inconnue.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON invalide.' });
    console.error(err);
    res.status(500).json({ error: 'Erreur interne.' });
  });

  if (!BASE) return { app, db };
  const outer = express();
  outer.disable('x-powered-by');
  outer.set('trust proxy', app.get('trust proxy'));
  outer.use((req, res, next) => (req.path === BASE ? res.redirect(301, BASE + '/' + (req.url.split('?')[1] ? '?' + req.url.split('?')[1] : '')) : next()));
  outer.use(BASE, app);
  outer.use((req, res) => res.status(404).send('Not found'));
  return { app: outer, db };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const port = Number(process.env.PORT) || 3000;
  const { app } = createApp();
  app.listen(port, () => console.log(`plan-me disponible sur http://localhost:${port}${process.env.BASE_PATH || ''}`));
}
