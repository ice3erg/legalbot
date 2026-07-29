import { config } from './config.js';

const TZ = config.tz;

const partsFmt = new Intl.DateTimeFormat('ru-RU', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function zonedParts(date) {
  const p = Object.fromEntries(partsFmt.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    year: +p.year,
    month: +p.month,
    day: +p.day,
    hour: +(p.hour === '24' ? '00' : p.hour),
    minute: +p.minute,
  };
}

/** Смещение часового пояса в миллисекундах на момент date */
function offsetMs(date) {
  const p = zonedParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
  return asUtc - Math.floor(date.getTime() / 60000) * 60000;
}

/** Локальные дата+время в нужном поясе → Date в UTC */
export function zonedToUtc(year, month, day, hour, minute) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let ts = guess - offsetMs(new Date(guess));
  // повторный проход на случай перехода на летнее время
  ts = guess - offsetMs(new Date(ts));
  return new Date(ts);
}

/** YYYY-MM-DD в поясе отображения */
export function dateKey(date) {
  const p = zonedParts(date);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function todayKey() {
  return dateKey(new Date());
}

/** Сдвиг ключа даты на N дней */
export function shiftKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + days * 86400000;
  const dt = new Date(t);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate(),
  ).padStart(2, '0')}`;
}

/** 1=понедельник ... 7=воскресенье */
export function weekdayOf(key) {
  const [y, m, d] = key.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

export function keyAndTimeToUtc(key, hhmm) {
  const [y, m, d] = key.split('-').map(Number);
  const [hh, mi] = hhmm.split(':').map(Number);
  return zonedToUtc(y, m, d, hh, mi);
}

export const WEEKDAYS = ['', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];
const WEEKDAYS_SHORT = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
const MONTHS = ['', 'января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

export function fmtTime(date) {
  const p = zonedParts(date);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export function fmtDate(dateOrKey) {
  const key = typeof dateOrKey === 'string' ? dateOrKey : dateKey(dateOrKey);
  const [, m, d] = key.split('-').map(Number);
  return `${d} ${MONTHS[m]}`;
}

export function fmtDateWithWeekday(dateOrKey) {
  const key = typeof dateOrKey === 'string' ? dateOrKey : dateKey(dateOrKey);
  return `${fmtDate(key)}, ${WEEKDAYS_SHORT[weekdayOf(key)]}`;
}

export function fmtFull(date) {
  return `${fmtDate(date)}, ${WEEKDAYS_SHORT[weekdayOf(dateKey(date))]} в ${fmtTime(date)} (${config.tzLabel})`;
}

/** Разбор строки вида "10:00 12:30 15:00" или "10:00, 12:30" */
export function parseTimes(input) {
  const raw = String(input || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const ok = [];
  const bad = [];
  for (const item of raw) {
    const m = item.match(/^(\d{1,2})[:.]?(\d{2})$/);
    if (!m) {
      bad.push(item);
      continue;
    }
    const hh = +m[1];
    const mi = +m[2];
    if (hh > 23 || mi > 59) {
      bad.push(item);
      continue;
    }
    ok.push(`${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`);
  }
  return { times: [...new Set(ok)].sort(), bad };
}
