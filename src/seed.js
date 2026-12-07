// Données de démonstration (optionnelles, proposées à l'installation)
import { hashPassword, randomToken } from './auth.js';
import { addDays, mondayOf } from './util.js';

export function seedDemo(db, adminId) {
  const site = (name, address) => Number(db.prepare('INSERT INTO sites (name, address) VALUES (?, ?)').run(name, address).lastInsertRowid);
  const pos = (name, color) => Number(db.prepare('INSERT INTO positions (name, color) VALUES (?, ?)').run(name, color).lastInsertRowid);
  const s1 = site('Boutique Centre', '12 rue de la République');
  const s2 = site('Boutique Gare', 'Place de la Gare');
  const vente = pos('Vente', '#3b82f6');
  const caisse = pos('Caisse', '#f59e0b');
  const reserve = pos('Réserve', '#10b981');
  const gerant = db.prepare("SELECT id FROM positions WHERE lower(name) IN ('gérant', 'gerant')").get()?.id ?? pos('Gérant', '#1f2a44');
  db.prepare('INSERT OR IGNORE INTO user_positions (user_id, position_id) VALUES (?, ?)').run(adminId, gerant);
  db.prepare('INSERT INTO user_sites (user_id, site_id) VALUES (?, ?), (?, ?)').run(adminId, s1, adminId, s2);

  const pw = hashPassword('demo1234');
  const colors = ['#ef4444', '#8b5cf6', '#0ea5e9', '#14b8a6', '#f97316', '#ec4899', '#84cc16', '#6366f1'];
  const people = [
    ['Camille Martin', 'manager', 39, [s1], [vente, caisse, reserve, gerant]],
    ['Lucas Bernard', 'employee', 35, [s1], [vente, caisse]],
    ['Emma Petit', 'employee', 35, [s1, s2], [vente, reserve]],
    ['Hugo Durand', 'employee', 24, [s1], [caisse]],
    ['Léa Moreau', 'employee', 35, [s2], [vente, caisse]],
    ['Nathan Laurent', 'employee', 28, [s2], [reserve, vente]],
    ['Chloé Simon', 'employee', 35, [s1, s2], [caisse, vente]],
    ['Louis Michel', 'employee', 20, [s2], [caisse]],
  ];
  const ids = people.map(([name, role, hours, sites, poss], i) => {
    const email = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(' ', '.') + '@demo.fr';
    const id = Number(db.prepare(`INSERT INTO users (name, email, password_hash, role, contract_hours, color, ical_token) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(name, email, pw, role, hours, colors[i], randomToken(18)).lastInsertRowid);
    for (const s of sites) db.prepare('INSERT INTO user_sites (user_id, site_id) VALUES (?, ?)').run(id, s);
    for (const p of poss) db.prepare('INSERT INTO user_positions (user_id, position_id) VALUES (?, ?)').run(id, p);
    return id;
  });

  const need = db.prepare('INSERT INTO needs (site_id, position_id, weekday, start_time, end_time, break_minutes, count) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (let d = 0; d < 6; d++) {
    need.run(s1, vente, d, '09:00', '13:00', 0, 1);
    need.run(s1, vente, d, '14:00', '19:30', 0, 1);
    need.run(s1, caisse, d, '10:00', '18:00', 60, 1);
    if (d === 1 || d === 4) need.run(s1, reserve, d, '07:00', '11:00', 0, 1);
    need.run(s2, vente, d, '08:00', '14:00', 20, 1);
    need.run(s2, caisse, d, '13:00', '20:00', 30, 1);
  }
  need.run(s2, reserve, 2, '06:00', '10:00', 0, 1);

  const av = db.prepare('INSERT INTO availabilities (user_id, kind, weekday, date, start_time, end_time, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
  av.run(ids[3], 'indispo', 2, null, '00:00', '23:59', 'Cours le mercredi');
  av.run(ids[1], 'dispo', 5, null, '09:00', '20:00', 'Volontaire le samedi');
  av.run(ids[7], 'indispo', 0, null, '00:00', '12:00', '');

  const pref = db.prepare('INSERT INTO preferences (user_id, site_id, position_id, weekday, start_time, end_time, note) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const d of [0, 4]) pref.run(ids[3], s1, caisse, d, '10:00', '14:00', 'Préfère les matinées');
  for (const d of [1, 3]) pref.run(ids[1], s1, vente, d, '14:00', '19:30', '');

  const nextMonday = addDays(mondayOf(new Date().toISOString().slice(0, 10)), 7);
  db.prepare("INSERT INTO leaves (user_id, type, start_date, end_date, comment, status) VALUES (?, 'Congés payés', ?, ?, 'Vacances', 'pending')")
    .run(ids[2], addDays(nextMonday, 7), addDays(nextMonday, 11));
}
