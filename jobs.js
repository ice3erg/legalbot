import { randomUUID } from 'node:crypto';
import { query } from './db.js';
import { config } from './config.js';
import * as repo from './repo.js';
import { dateKey, fmtFull, todayKey } from './time.js';

const HOLDER = randomUUID();
const LEASE_SECONDS = 90;

/** Только один процесс выполняет джобу — переживает рестарт сервера */
async function acquireLease(name) {
  const { rows } = await query(
    `INSERT INTO job_leases (name, holder, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))
     ON CONFLICT (name) DO UPDATE
       SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
       WHERE job_leases.holder = EXCLUDED.holder OR job_leases.expires_at < now()
     RETURNING holder`,
    [name, HOLDER, LEASE_SECONDS],
  );
  return rows[0]?.holder === HOLDER;
}

const TEXTS = {
  day: (b) =>
    [
      '⏰ <b>Напоминание</b>',
      '',
      `Завтра у вас консультация: <b>${fmtFull(b.starts_at)}</b>.`,
      '',
      'Если планы изменились — отмените запись в боте, чтобы окно освободилось.',
    ].join('\n'),
  hour: (b) =>
    [
      '⏰ <b>Через час консультация</b>',
      '',
      `${fmtFull(b.starts_at)}`,
      '',
      'Подготовьте документы по вашему вопросу, если они есть.',
    ].join('\n'),
};

async function sendDueReminders(api) {
  const { rows } = await query(
    `SELECT r.id, r.kind, b.id AS booking_id, b.status, s.starts_at, c.tg_id
       FROM reminders r
       JOIN bookings b ON b.id = r.booking_id
       JOIN slots s ON s.id = b.slot_id
       JOIN clients c ON c.id = b.client_id
      WHERE r.sent_at IS NULL AND r.send_at <= now() AND s.starts_at > now()
        AND b.status = 'booked'
      ORDER BY r.send_at
      LIMIT 30`,
  );

  for (const r of rows) {
    try {
      await api.sendMessage(r.tg_id, TEXTS[r.kind](r), { parse_mode: 'HTML' });
    } catch (err) {
      console.error(`Напоминание ${r.id} не доставлено:`, err.message);
    }
    await query('UPDATE reminders SET sent_at = now() WHERE id = $1', [r.id]);
  }

  // просроченные помечаем, чтобы не копились
  await query(
    `UPDATE reminders r SET sent_at = now()
       FROM bookings b JOIN slots s ON s.id = b.slot_id
      WHERE r.booking_id = b.id AND r.sent_at IS NULL AND s.starts_at <= now()`,
  );
}

/** Сводка владелице о записях на сегодня */
async function morningDigest(api) {
  const list = await repo.upcomingBookings(20);
  const today = list.filter((b) => dateKey(b.starts_at) === todayKey());
  if (!today.length) return;

  const text = [
    `☀️ <b>Сегодня консультаций: ${today.length}</b>`,
    '',
    ...today.map((b) => `• ${fmtFull(b.starts_at)} — ${b.name}`),
  ].join('\n');

  for (const id of config.adminIds) {
    await api.sendMessage(id, text, { parse_mode: 'HTML' }).catch(() => {});
  }
}

export function startJobs(bot) {
  let lastDigestDay = null;

  const tick = async () => {
    try {
      if (!(await acquireLease('reminders'))) return;
      await sendDueReminders(bot.api);

      const now = new Date();
      const hourHere = Number(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: config.tz,
          hour: '2-digit',
          hour12: false,
        }).format(now),
      );
      const dayHere = now.toDateString();

      if (hourHere >= 9 && lastDigestDay !== dayHere) {
        lastDigestDay = dayHere;
        await morningDigest(bot.api);
      }
    } catch (err) {
      console.error('Ошибка джобы:', err);
    }
  };

  const daily = async () => {
    try {
      if (!(await acquireLease('template'))) return;
      const { created } = await repo.applyTemplate();
      if (created) console.log(`Шаблон недели: создано окон ${created}`);
    } catch (err) {
      console.error('Ошибка раскатки шаблона:', err);
    }
  };

  const t1 = setInterval(tick, 60_000);
  const t2 = setInterval(daily, 6 * 60 * 60_000);
  tick();
  daily();

  return () => {
    clearInterval(t1);
    clearInterval(t2);
  };
}
