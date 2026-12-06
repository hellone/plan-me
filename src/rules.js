// Moteur de contrôle des règles légales / conventionnelles.
import { toMin, dateOf, addDays, mondayOf, workMin, durationMin, fmtH, DAY, frDate, weekday } from './util.js';

const H = 60;

/**
 * Contrôle le planning d'un salarié.
 * @param {object[]} shifts  créneaux du salarié (idéalement de from-7j à to+7j pour le contexte)
 * @param {object} ctx { rules, contractHours, leaves:[{start_date,end_date,type}], availabilities:[...], from, to }
 * @returns alertes dont la date est dans [from, to]
 */
export function checkUser(shifts, ctx) {
  const { rules, contractHours = 0, leaves = [], availabilities = [], from, to } = ctx;
  const list = [...shifts].sort((a, b) => toMin(a.start) - toMin(b.start));
  const alerts = [];
  const push = (a) => {
    if (a.date >= from && a.date <= to) alerts.push(a);
  };

  // Chevauchements
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length && toMin(list[j].start) < toMin(list[i].end); j++) {
      push({ severity: 'error', code: 'overlap', date: dateOf(list[j].start), shift_ids: [list[i].id, list[j].id],
        message: 'Deux créneaux se chevauchent.' });
    }
  }

  // Congés / indisponibilités / pause
  for (const s of list) {
    const d = dateOf(s.start);
    const leave = leaves.find((l) => l.start_date <= d && d <= l.end_date);
    if (leave) push({ severity: 'error', code: 'leave', date: d, shift_ids: [s.id], message: `Salarié en absence (${leave.type}) ce jour.` });
    const un = unavailableFor(availabilities, s);
    if (un) push({ severity: 'warning', code: 'unavailable', date: d, shift_ids: [s.id], message: `Indisponibilité déclarée${un.note ? ' : ' + un.note : ''}.` });
    if (rules.breakAfterHours && durationMin(s) > rules.breakAfterHours * H && (s.break_minutes || 0) < rules.minBreakMinutes) {
      push({ severity: 'warning', code: 'break', date: d, shift_ids: [s.id],
        message: `Pause d'au moins ${rules.minBreakMinutes} min requise au-delà de ${rules.breakAfterHours}h de travail.` });
    }
  }

  // Regroupement par jour (date de début)
  const byDay = new Map();
  for (const s of list) {
    const d = dateOf(s.start);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(s);
  }
  const days = [...byDay.keys()].sort();

  for (const d of days) {
    const ds = byDay.get(d);
    const ids = ds.map((s) => s.id);
    const work = ds.reduce((t, s) => t + workMin(s), 0);
    if (work > rules.maxDailyHours * H) {
      push({ severity: 'error', code: 'daily_max', date: d, shift_ids: ids,
        message: `${fmtH(work)} de travail sur la journée (max ${rules.maxDailyHours}h).` });
    }
    const amp = Math.max(...ds.map((s) => toMin(s.end))) - Math.min(...ds.map((s) => toMin(s.start)));
    if (amp > rules.maxAmplitudeHours * H) {
      push({ severity: 'error', code: 'amplitude', date: d, shift_ids: ids,
        message: `Amplitude de ${fmtH(amp)} (max ${rules.maxAmplitudeHours}h).` });
    }
  }

  // Repos quotidien entre deux journées travaillées consécutives
  for (let i = 1; i < days.length; i++) {
    if (addDays(days[i - 1], 1) !== days[i]) continue;
    const prevEnd = Math.max(...byDay.get(days[i - 1]).map((s) => toMin(s.end)));
    const next = byDay.get(days[i]);
    const nextStart = Math.min(...next.map((s) => toMin(s.start)));
    const rest = nextStart - prevEnd;
    if (rest >= 0 && rest < rules.minDailyRestHours * H) {
      push({ severity: 'error', code: 'daily_rest', date: days[i], shift_ids: next.map((s) => s.id),
        message: `Repos de ${fmtH(rest)} seulement depuis la veille (min ${rules.minDailyRestHours}h).` });
    }
  }

  // Jours consécutifs travaillés
  let run = 1;
  for (let i = 1; i <= days.length; i++) {
    if (i < days.length && addDays(days[i - 1], 1) === days[i]) {
      run++;
      if (run === rules.maxConsecutiveDays + 1) {
        push({ severity: 'error', code: 'consecutive', date: days[i], shift_ids: byDay.get(days[i]).map((s) => s.id),
          message: `Plus de ${rules.maxConsecutiveDays} jours travaillés consécutifs.` });
      }
    } else run = 1;
  }

  // Contrôles hebdomadaires (lundi → dimanche) pour chaque semaine touchant [from, to]
  for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) {
    const wEnd = addDays(w, 6);
    const ws = list.filter((s) => dateOf(s.start) >= w && dateOf(s.start) <= wEnd);
    if (!ws.length) continue;
    const ids = ws.map((s) => s.id);
    const lastDate = dateOf(ws[ws.length - 1].start);
    const reportDate = lastDate < from ? from : lastDate > to ? to : lastDate;
    const work = ws.reduce((t, s) => t + workMin(s), 0);
    if (work > rules.maxWeeklyHours * H) {
      push({ severity: 'error', code: 'weekly_max', date: reportDate, shift_ids: ids, week: w,
        message: `${fmtH(work)} sur la semaine (max ${rules.maxWeeklyHours}h).` });
    } else if (rules.warnOverContract && contractHours > 0 && work > contractHours * H) {
      push({ severity: 'info', code: 'over_contract', date: reportDate, shift_ids: ids, week: w,
        message: `${fmtH(work - contractHours * H)} au-delà du contrat (${fmtH(contractHours * H)}/sem.) : heures complémentaires/supplémentaires.` });
    }
    // Repos hebdomadaire : il faut une plage sans travail >= minWeeklyRest qui touche la semaine.
    const wStart = toMin(w);
    const wStop = toMin(addDays(w, 7));
    // (au moins 24h de cette plage doivent tomber dans la semaine civile)
    const gaps = [];
    let prevEnd = -Infinity;
    for (const s of list) {
      gaps.push([prevEnd, toMin(s.start)]);
      prevEnd = Math.max(prevEnd, toMin(s.end));
    }
    gaps.push([prevEnd, Infinity]);
    const ok = gaps.some(([a, b]) => b - a >= rules.minWeeklyRestHours * H
      && Math.min(b, wStop) - Math.max(a, wStart) >= Math.min(24, rules.minWeeklyRestHours) * H);
    if (!ok) {
      push({ severity: 'error', code: 'weekly_rest', date: reportDate, shift_ids: ids, week: w,
        message: `Pas de repos hebdomadaire de ${rules.minWeeklyRestHours}h consécutives.` });
    }
  }

  return alerts;
}

export function unavailableFor(availabilities, s) {
  const d = dateOf(s.start);
  const st = toMin(s.start), en = toMin(s.end);
  return availabilities.find((a) => {
    if (a.kind !== 'indispo') return false;
    if (a.date ? a.date !== d : a.weekday !== weekday(d)) return false;
    const as = toMin(`${d}T${a.start_time}`);
    let ae = toMin(`${d}T${a.end_time}`);
    if (ae <= as) ae += DAY;
    if (a.end_time === '23:59') ae += 1;
    return st < ae && en > as;
  });
}

export function availableFor(availabilities, s) {
  const d = dateOf(s.start);
  const st = toMin(s.start), en = toMin(s.end);
  return availabilities.some((a) => {
    if (a.kind !== 'dispo') return false;
    if (a.date ? a.date !== d : a.weekday !== weekday(d)) return false;
    const as = toMin(`${d}T${a.start_time}`);
    let ae = toMin(`${d}T${a.end_time}`);
    if (ae <= as) ae += DAY;
    if (a.end_time === '23:59') ae += 1;
    return st >= as && en <= ae;
  });
}

export function describeRules(r) {
  return [
    `Durée quotidienne max : ${r.maxDailyHours}h`,
    `Durée hebdomadaire max : ${r.maxWeeklyHours}h`,
    `Amplitude max : ${r.maxAmplitudeHours}h`,
    `Repos quotidien min : ${r.minDailyRestHours}h`,
    `Repos hebdomadaire min : ${r.minWeeklyRestHours}h`,
    `Jours consécutifs max : ${r.maxConsecutiveDays}`,
    `Pause de ${r.minBreakMinutes} min après ${r.breakAfterHours}h`,
  ];
}
export { frDate };
