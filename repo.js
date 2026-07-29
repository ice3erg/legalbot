import { query, withTransaction } from './db.js';
import { config } from './config.js';
import { dateKey, keyAndTimeToUtc, shiftKey, todayKey, weekdayOf } from './time.js';

/* ---------- клиенты ---------- */

export async function upsertClient(from) {
  const { rows } = await query(
    `INSERT INTO clients (tg_id, username) VALUES ($1, $2)
     ON CONFLICT (tg_id) DO UPDATE SET username = EXCLUDED.username
     RETURNING *`,
    [from.id, from.username || null],
  );
  return rows[0];
}

export async function getClient(tgId) {
  const { rows } = await query('SELECT * FROM clients WHERE tg_id = $1', [tgId]);
  return rows[0] || null;
}

/* ---------- слоты ---------- */

/** Дни, в которых есть свободные окна (начиная с текущего момента) */
export async function freeDays(limitDays = 21) {
  const { rows } = await query(
    `SELECT starts_at FROM slots
      WHERE status = 'free' AND starts_at > now() + interval '1 hour'
      ORDER BY starts_at`,
  );
  const seen = [];
  for (const r of rows) {
    const key = dateKey(r.starts_at);
    if (!seen.includes(key)) seen.push(key);
    if (seen.length >= limitDays) break;
  }
  return seen;
}

export async function freeSlotsOfDay(key) {
  const from = keyAndTimeToUtc(key, '00:00');
  const to = keyAndTimeToUtc(shiftKey(key, 1), '00:00');
  const { rows } = await query(
    `SELECT * FROM slots
      WHERE status = 'free' AND starts_at >= $1 AND starts_at < $2
        AND starts_at > now() + interval '1 hour'
      ORDER BY starts_at`,
    [from, to],
  );
  return rows;
}

export async function slotsOfDay(key) {
  const from = keyAndTimeToUtc(key, '00:00');
  const to = keyAndTimeToUtc(shiftKey(key, 1), '00:00');
  const { rows } = await query(
    `SELECT s.*, b.id AS booking_id, b.name AS client_name
       FROM slots s
       LEFT JOIN bookings b ON b.slot_id = s.id AND b.status = 'booked'
      WHERE s.starts_at >= $1 AND s.starts_at < $2
      ORDER BY s.starts_at`,
    [from, to],
  );
  return rows;
}

export async function addSlots(key, times, source = 'manual') {
  let created = 0;
  let skipped = 0;
  for (const t of times) {
    const startsAt = keyAndTimeToUtc(key, t);
    if (startsAt.getTime() <= Date.now()) {
      skipped++;
      continue;
    }
    const { rowCount } = await query(
      `INSERT INTO slots (starts_at, duration, status, source)
       VALUES ($1, $2, 'free', $3)
       ON CONFLICT (starts_at) DO NOTHING`,
      [startsAt, config.durationMin, source],
    );
    if (rowCount) created++;
    else skipped++;
  }
  return { created, skipped };
}

/** Убирает свободные окна за день. Занятые не трогает. */
export async function closeDay(key) {
  const from = keyAndTimeToUtc(key, '00:00');
  const to = keyAndTimeToUtc(shiftKey(key, 1), '00:00');
  const { rowCount } = await query(
    `DELETE FROM slots WHERE status = 'free' AND starts_at >= $1 AND starts_at < $2`,
    [from, to],
  );
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM slots
      WHERE status = 'booked' AND starts_at >= $1 AND starts_at < $2`,
    [from, to],
  );
  return { removed: rowCount, keptBooked: rows[0].n };
}

export async function deleteSlot(id) {
  const { rowCount } = await query(`DELETE FROM slots WHERE id = $1 AND status = 'free'`, [id]);
  return rowCount > 0;
}

/* ---------- шаблон недели ---------- */

export async function getTemplate() {
  const { rows } = await query('SELECT * FROM week_template ORDER BY weekday');
  const map = {};
  for (const r of rows) map[r.weekday] = r.times;
  return map;
}

export async function setTemplateDay(weekday, times) {
  if (!times.length) {
    await query('DELETE FROM week_template WHERE weekday = $1', [weekday]);
    return;
  }
  await query(
    `INSERT INTO week_template (weekday, times) VALUES ($1, $2)
     ON CONFLICT (weekday) DO UPDATE SET times = EXCLUDED.times`,
    [weekday, times],
  );
}

/** Раскатывает шаблон на горизонт вперёд. Идемпотентно. */
export async function applyTemplate(days = config.templateHorizonDays) {
  const tpl = await getTemplate();
  if (!Object.keys(tpl).length) return { created: 0 };

  let created = 0;
  let key = todayKey();
  for (let i = 0; i < days; i++) {
    const times = tpl[weekdayOf(key)];
    if (times?.length) {
      const res = await addSlots(key, times, 'template');
      created += res.created;
    }
    key = shiftKey(key, 1);
  }
  return { created };
}

/* ---------- записи ---------- */

export async function activeBooking(clientId) {
  const { rows } = await query(
    `SELECT b.*, s.starts_at FROM bookings b
       JOIN slots s ON s.id = b.slot_id
      WHERE b.client_id = $1 AND b.status = 'booked' AND s.starts_at > now()
      ORDER BY s.starts_at LIMIT 1`,
    [clientId],
  );
  return rows[0] || null;
}

/** Атомарно занимает слот и создаёт запись. null — слот уже занят. */
export async function createBooking({ slotId, clientId, name, contact, question }) {
  return withTransaction(async (c) => {
    const { rows: slotRows } = await c.query(
      `UPDATE slots SET status = 'booked'
        WHERE id = $1 AND status = 'free' AND starts_at > now()
        RETURNING *`,
      [slotId],
    );
    if (!slotRows.length) return null;

    const { rows } = await c.query(
      `INSERT INTO bookings (slot_id, client_id, name, contact, question)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [slotId, clientId, name, contact, question],
    );
    const booking = rows[0];
    const startsAt = slotRows[0].starts_at;

    await c.query(
      `INSERT INTO reminders (booking_id, kind, send_at) VALUES
         ($1, 'day',  $2::timestamptz - interval '24 hours'),
         ($1, 'hour', $2::timestamptz - interval '1 hour')
       ON CONFLICT DO NOTHING`,
      [booking.id, startsAt],
    );

    await c.query('UPDATE clients SET name = $2, contact = $3 WHERE id = $1', [
      clientId,
      name,
      contact,
    ]);

    return { ...booking, starts_at: startsAt };
  });
}

export async function getBooking(id) {
  const { rows } = await query(
    `SELECT b.*, s.starts_at, c.tg_id FROM bookings b
       JOIN slots s ON s.id = b.slot_id
       JOIN clients c ON c.id = b.client_id
      WHERE b.id = $1`,
    [id],
  );
  return rows[0] || null;
}

export async function cancelBooking(id, by) {
  return withTransaction(async (c) => {
    const { rows } = await c.query(
      `UPDATE bookings SET status = 'cancelled', cancelled_by = $2
        WHERE id = $1 AND status = 'booked'
        RETURNING *`,
      [id, by],
    );
    if (!rows.length) return null;
    // окно снова свободно, если ещё не прошло
    await c.query(
      `UPDATE slots SET status = 'free' WHERE id = $1 AND starts_at > now()`,
      [rows[0].slot_id],
    );
    await c.query(`DELETE FROM reminders WHERE booking_id = $1 AND sent_at IS NULL`, [id]);
    const { rows: full } = await c.query(
      `SELECT b.*, s.starts_at, cl.tg_id FROM bookings b
         JOIN slots s ON s.id = b.slot_id
         JOIN clients cl ON cl.id = b.client_id
        WHERE b.id = $1`,
      [id],
    );
    return full[0];
  });
}

export async function markBooking(id, status) {
  const { rows } = await query(
    `UPDATE bookings SET status = $2 WHERE id = $1 RETURNING *`,
    [id, status],
  );
  if (status === 'no_show' && rows.length) {
    await query('UPDATE clients SET no_show = no_show + 1 WHERE id = $1', [rows[0].client_id]);
  }
  return rows[0] || null;
}

export async function upcomingBookings(limit = 20) {
  const { rows } = await query(
    `SELECT b.*, s.starts_at, c.tg_id, c.username, c.no_show
       FROM bookings b
       JOIN slots s ON s.id = b.slot_id
       JOIN clients c ON c.id = b.client_id
      WHERE b.status = 'booked' AND s.starts_at > now() - interval '2 hours'
      ORDER BY s.starts_at
      LIMIT $1`,
    [limit],
  );
  return rows;
}
