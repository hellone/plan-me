import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { checkUser } from '../src/rules.js';
import { DEFAULT_RULES } from '../src/db.js';
import { addDays, mondayOf } from '../src/util.js';

const week = addDays(mondayOf(new Date().toISOString().slice(0, 10)), 7);

function client(base) {
  let cookie = '';
  return async (method, url, body) => {
    const r = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'planning', cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : await r.text() };
  };
}

test('règles : repos quotidien, amplitude, durée max, repos hebdo', () => {
  const mk = (id, s, e, b = 0) => ({ id, start: s, end: e, break_minutes: b });
  const shifts = [
    mk(1, `${week}T14:00`, `${week}T23:00`, 30),
    mk(2, `${addDays(week, 1)}T06:00`, `${addDays(week, 1)}T12:00`),
    mk(3, `${addDays(week, 2)}T06:00`, `${addDays(week, 2)}T20:00`, 60),
  ];
  const a = checkUser(shifts, { rules: DEFAULT_RULES, contractHours: 35, from: week, to: addDays(week, 6) });
  const codes = a.map((x) => x.code);
  assert.ok(codes.includes('daily_rest'));
  assert.ok(codes.includes('amplitude'));
  assert.ok(codes.includes('daily_max'));
  const seven = Array.from({ length: 7 }, (_, i) => mk(10 + i, `${addDays(week, i)}T09:00`, `${addDays(week, i)}T15:00`));
  const b = checkUser(seven, { rules: DEFAULT_RULES, contractHours: 35, from: week, to: addDays(week, 6) }).map((x) => x.code);
  assert.ok(b.includes('consecutive'));
  assert.ok(b.includes('weekly_rest'));
  assert.ok(b.includes('over_contract'));
});

test('parcours complet API', async () => {
  const { app } = createApp({ dbFile: ':memory:' });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const api = client(base);
    assert.equal((await api('GET', '/api/setup-status')).body.needsSetup, true);
    assert.equal((await api('POST', '/api/setup', { name: 'Admin', email: 'a@x.fr', password: 'motdepasse', orgName: 'Test', demo: true })).status, 200);
    // CSRF
    const raw = await fetch(base + '/api/logout', { method: 'POST' });
    assert.equal(raw.status, 403);

    const boot = (await api('GET', '/api/bootstrap')).body;
    assert.equal(boot.sites.length, 2);
    const site = boot.sites.find((s) => s.name === 'Boutique Centre').id;

    const gen = (await api('POST', '/api/planning/generate', { site_id: site, week })).body;
    assert.ok(gen.created > 10, JSON.stringify(gen));
    let p = (await api('GET', `/api/planning?site=${site}&week=${week}`)).body;
    assert.equal(p.shifts.length, gen.created);
    const errors = p.alerts.filter((a) => a.severity === 'error');
    assert.equal(errors.length, 0, JSON.stringify(errors));
    // Mercredi : Hugo indisponible -> ne doit pas être planifié
    const hugo = boot.users.find((u) => u.name === 'Hugo Durand').id;
    assert.ok(!p.shifts.some((s) => s.user_id === hugo && s.date === addDays(week, 2)));

    // Créer un créneau en violation (repos quotidien)
    const lucas = boot.users.find((u) => u.name === 'Lucas Bernard').id;
    await api('POST', '/api/shifts', { site_id: site, user_id: lucas, date: addDays(week, 6), start_time: '18:00', end_time: '23:30' });
    await api('POST', '/api/shifts', { site_id: site, user_id: lucas, date: addDays(week, 6), start_time: '20:00', end_time: '22:00' });
    p = (await api('GET', `/api/planning?site=${site}&week=${week}`)).body;
    assert.ok(p.alerts.some((a) => a.code === 'overlap' && a.user_id === lucas));

    // Modèle + application
    const t = (await api('POST', '/api/templates', { site_id: site, week, name: 'Semaine type' })).body;
    assert.ok(t.count > 0);
    const w2 = addDays(week, 7);
    await api('POST', `/api/templates/${t.id}/apply`, { site_id: site, week: w2 });
    assert.equal((await api('GET', `/api/planning?site=${site}&week=${w2}`)).body.shifts.length, t.count);

    // Publication + vue salarié + échange
    assert.ok((await api('POST', '/api/planning/publish', { site_id: site, week })).body.published > 0);
    const emp = client(base);
    assert.equal((await emp('POST', '/api/login', { email: 'lucas.bernard@demo.fr', password: 'demo1234' })).status, 200);
    const mine = (await emp('GET', `/api/my/shifts?from=${week}&to=${addDays(week, 6)}`)).body.shifts;
    assert.ok(mine.length > 0);
    assert.equal((await emp('GET', `/api/planning?site=${site}&week=${week}`)).status, 403);
    assert.equal((await emp('POST', '/api/swaps', { shift_id: mine[0].id, message: 'Qui peut ?' })).status, 200);
    const chloe = client(base);
    await chloe('POST', '/api/login', { email: 'chloe.simon@demo.fr', password: 'demo1234' });
    const sw = (await chloe('GET', '/api/swaps')).body.find((x) => x.shift_id === mine[0].id);
    assert.ok(sw);
    assert.equal((await chloe('POST', `/api/swaps/${sw.id}/accept`)).status, 200);
    assert.equal((await api('POST', `/api/swaps/${sw.id}/decide`, { status: 'approved' })).status, 200);
    p = (await api('GET', `/api/planning?site=${site}&week=${week}`)).body;
    assert.equal(p.shifts.find((s) => s.id === mine[0].id).user_id, sw && boot.users.find((u) => u.name === 'Chloé Simon').id);

    // Congés
    assert.equal((await emp('POST', '/api/leaves', { type: 'Congés payés', start_date: w2, end_date: addDays(w2, 2) })).body.status, 'pending');
    const lv = (await api('GET', '/api/leaves')).body.leaves.find((l) => l.user_id === lucas);
    await api('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });
    p = (await api('GET', `/api/planning?site=${site}&week=${w2}`)).body;
    if (p.shifts.some((s) => s.user_id === lucas && s.date <= addDays(w2, 2))) assert.ok(p.alerts.some((a) => a.code === 'leave'));

    // Export & iCal
    const csv = await api('GET', `/api/planning/export.csv?site=${site}&week=${week}`);
    assert.ok(csv.body.includes('Salarié'));
    const me = (await emp('GET', '/api/me')).body.user;
    const ics = await fetch(`${base}/ical/${me.ical_token}.ics`).then((r) => r.text());
    assert.ok(ics.includes('BEGIN:VCALENDAR'));
  } finally {
    srv.close();
  }
});

test('génération : préférences horaires placées en premier, reste complété', async () => {
  const { openDb } = await import('../src/db.js');
  const { seedDemo } = await import('../src/seed.js');
  const { generate, coverage } = await import('../src/planning.js');
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (name, email, password_hash, role, ical_token) VALUES ('A', 'a@x', 'x', 'admin', 't')").run();
  seedDemo(db, 1);
  const hugo = db.prepare("SELECT id FROM users WHERE name = 'Hugo Durand'").get().id;
  const r = generate(db, 1, week);
  assert.equal(r.preferred, 4);
  const mon = db.prepare('SELECT * FROM shifts WHERE user_id = ? AND start LIKE ?').all(hugo, `${week}%`);
  assert.equal(mon.length, 1);
  assert.equal(mon[0].start.slice(11), '10:00');
  // le besoin Caisse 10h-18h du lundi est couvert ; Hugo (préférence 10h-14h) est prolongé en un seul créneau
  const cov = coverage(db, 1, week);
  assert.ok(cov.every((c) => c.covered >= c.required), JSON.stringify(cov.filter((c) => c.covered < c.required)));
  // aucun salarié n'a deux créneaux collés sur le même poste
  const all = db.prepare('SELECT * FROM shifts WHERE site_id = 1').all();
  assert.ok(!all.some((a) => all.some((b) => b.user_id === a.user_id && b.start === a.end && b.position_id === a.position_id)));
});

test('génération : une préférence sans besoin correspondant est ignorée', async () => {
  const { openDb } = await import('../src/db.js');
  const { seedDemo } = await import('../src/seed.js');
  const { generate } = await import('../src/planning.js');
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (name, email, password_hash, role, ical_token) VALUES ('A', 'a@x', 'x', 'admin', 't')").run();
  seedDemo(db, 1);
  const lucas = db.prepare("SELECT id FROM users WHERE name = 'Lucas Bernard'").get().id;
  // dimanche soir : aucun besoin défini ce jour-là
  db.prepare("INSERT INTO preferences (user_id, site_id, weekday, start_time, end_time) VALUES (?, 1, 6, '19:00', '22:00')").run(lucas);
  generate(db, 1, week);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shifts WHERE start LIKE ?').get(`${addDays(week, 6)}%`).n, 0);
});

test('génération : un contrat à 0 h (gérant) n\'est jamais placé, le trou est remonté', async () => {
  const { openDb } = await import('../src/db.js');
  const { seedDemo } = await import('../src/seed.js');
  const { generate } = await import('../src/planning.js');
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (name, email, password_hash, role, ical_token) VALUES ('A', 'a@x', 'x', 'admin', 't')").run();
  seedDemo(db, 1);
  db.prepare('UPDATE users SET contract_hours = 0 WHERE id = 1').run();
  db.prepare("INSERT INTO preferences (user_id, site_id, weekday, start_time, end_time) VALUES (1, 1, 5, '23:00', '01:00')").run();
  db.prepare("INSERT INTO needs (site_id, position_id, weekday, start_time, end_time, break_minutes, count) VALUES (1, NULL, 5, '23:00', '01:00', 0, 9)").run();
  const r = generate(db, 1, week);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shifts WHERE user_id = 1').get().n, 0);
  const gap = r.unfilled.find((u) => u.start_time === '23:00');
  assert.ok(gap && gap.start === `${addDays(week, 5)}T23:00` && gap.end === `${addDays(week, 6)}T01:00`, JSON.stringify(r.unfilled));
});

test('le poste « Gérant » figure toujours dans les postes', async () => {
  const { openDb } = await import('../src/db.js');
  const db = openDb(':memory:');
  assert.deepEqual(db.prepare('SELECT name FROM positions').all().map((p) => p.name), ['Gérant']);
});

test('non salarié (gérant) : aucune alerte légale, colonne migrée', async () => {
  const { openDb } = await import('../src/db.js');
  const { alertsForUsers } = await import('../src/planning.js');
  const db = openDb(':memory:');
  db.prepare("INSERT INTO users (name, email, password_hash, role, ical_token, contract_hours) VALUES ('G', 'g@x', 'x', 'admin', 't', 0)").run();
  db.prepare("INSERT INTO sites (name) VALUES ('S')").run();
  // 23h-01h puis 08h-12h : repos de 7h seulement
  db.prepare(`INSERT INTO shifts (site_id, user_id, start, end) VALUES (1, 1, ?, ?), (1, 1, ?, ?)`).run(`${week}T23:00`, `${addDays(week, 1)}T01:00`, `${addDays(week, 1)}T08:00`, `${addDays(week, 1)}T12:00`);
  assert.ok(alertsForUsers(db, [1], week, addDays(week, 6)).length > 0);
  db.prepare('UPDATE users SET exempt = 1 WHERE id = 1').run();
  assert.equal(alertsForUsers(db, [1], week, addDays(week, 6)).length, 0);
});

test('génération : 10h-11h30 puis 11h30-14h pour le même salarié deviennent 10h-14h', async () => {
  const { openDb } = await import('../src/db.js');
  const { generate } = await import('../src/planning.js');
  const db = openDb(':memory:');
  db.prepare("INSERT INTO sites (name) VALUES ('S')").run();
  db.prepare("INSERT INTO users (name, email, password_hash, role, ical_token, contract_hours) VALUES ('M', 'm@x', 'x', 'employee', 't', 35)").run();
  db.prepare('INSERT INTO user_sites (user_id, site_id) VALUES (1, 1)').run();
  db.prepare("INSERT INTO preferences (user_id, site_id, weekday, start_time, end_time) VALUES (1, 1, 0, '10:00', '11:30')").run();
  db.prepare("INSERT INTO needs (site_id, position_id, weekday, start_time, end_time, break_minutes, count) VALUES (1, NULL, 0, '10:00', '11:30', 0, 1), (1, NULL, 0, '11:30', '14:00', 0, 1)").run();
  generate(db, 1, week);
  const s = db.prepare('SELECT start, end FROM shifts ORDER BY start').all().map((x) => `${x.start.slice(11)}-${x.end.slice(11)}`);
  assert.deepEqual(s, ['10:00-14:00']);
});
