// Dates "naïves" locales : 'YYYY-MM-DD' et 'YYYY-MM-DDTHH:MM'. On calcule en minutes depuis l'époque (UTC fictif).
export const DAY = 1440;

export function toMin(dt) {
  const [d, t = '00:00'] = dt.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  return Date.UTC(y, m - 1, day, h, mi) / 60000;
}

export function fromMin(min) {
  const d = new Date(min * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export const dateOf = (dt) => dt.slice(0, 10);
export const timeOf = (dt) => dt.slice(11, 16);

export function addDays(date, n) {
  return fromMin(toMin(date) + n * DAY).slice(0, 10);
}

// 0 = lundi ... 6 = dimanche
export function weekday(date) {
  return (new Date(toMin(date) * 60000).getUTCDay() + 6) % 7;
}

export function mondayOf(date) {
  return addDays(date, -weekday(date));
}

export function isDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}
export function isTime(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}
export function isDateTime(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

// Construit début/fin d'un créneau à partir d'une date + heures ; si fin <= début, la fin est le lendemain.
export function slot(date, start, end) {
  const s = `${date}T${start}`;
  let e = `${date}T${end}`;
  if (toMin(e) <= toMin(s)) e = `${addDays(date, 1)}T${end}`;
  return { start: s, end: e };
}

export function durationMin(shift) {
  return toMin(shift.end) - toMin(shift.start);
}
export function workMin(shift) {
  return Math.max(0, durationMin(shift) - (shift.break_minutes || 0));
}

export const fmtH = (min) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
};

export const frDate = (date) => {
  const [y, m, d] = date.split('-');
  return `${d}/${m}/${y}`;
};
