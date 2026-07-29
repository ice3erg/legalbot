import { query } from './db.js';

/** Адаптер хранилища сессий grammY поверх Postgres */
export const pgSessionStorage = {
  async read(key) {
    const { rows } = await query('SELECT data FROM sessions WHERE tg_id = $1', [Number(key)]);
    return rows[0]?.data ?? undefined;
  },
  async write(key, value) {
    await query(
      `INSERT INTO sessions (tg_id, data, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (tg_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [Number(key), value],
    );
  },
  async delete(key) {
    await query('DELETE FROM sessions WHERE tg_id = $1', [Number(key)]);
  },
};

export const initialSession = () => ({ step: null, draft: {} });
