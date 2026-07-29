import { pool, withTransaction } from './db.js';

const MIGRATIONS = [
  {
    id: 1,
    name: 'init',
    sql: `
      CREATE TABLE clients (
        id          BIGSERIAL PRIMARY KEY,
        tg_id       BIGINT UNIQUE NOT NULL,
        username    TEXT,
        name        TEXT,
        contact     TEXT,
        no_show     INT NOT NULL DEFAULT 0,
        blocked     BOOLEAN NOT NULL DEFAULT FALSE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE slots (
        id          BIGSERIAL PRIMARY KEY,
        starts_at   TIMESTAMPTZ NOT NULL UNIQUE,
        duration    INT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'free',  -- free | booked | closed
        source      TEXT NOT NULL DEFAULT 'manual', -- manual | template
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX slots_lookup ON slots (starts_at) WHERE status = 'free';

      CREATE TABLE bookings (
        id           BIGSERIAL PRIMARY KEY,
        slot_id      BIGINT NOT NULL REFERENCES slots(id) ON DELETE CASCADE,
        client_id    BIGINT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        name         TEXT NOT NULL,
        contact      TEXT NOT NULL,
        question     TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'booked', -- booked | done | cancelled | no_show
        cancelled_by TEXT,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX bookings_one_active_per_slot
        ON bookings (slot_id) WHERE status = 'booked';
      CREATE INDEX bookings_client ON bookings (client_id, status);

      CREATE TABLE reminders (
        id          BIGSERIAL PRIMARY KEY,
        booking_id  BIGINT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,           -- day | hour
        send_at     TIMESTAMPTZ NOT NULL,
        sent_at     TIMESTAMPTZ,
        UNIQUE (booking_id, kind)
      );
      CREATE INDEX reminders_pending ON reminders (send_at) WHERE sent_at IS NULL;

      CREATE TABLE week_template (
        weekday     INT PRIMARY KEY,          -- 1=пн ... 7=вс
        times       TEXT[] NOT NULL DEFAULT '{}'
      );

      CREATE TABLE sessions (
        tg_id       BIGINT PRIMARY KEY,
        data        JSONB NOT NULL DEFAULT '{}',
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE job_leases (
        name        TEXT PRIMARY KEY,
        holder      TEXT NOT NULL,
        expires_at  TIMESTAMPTZ NOT NULL
      );
    `,
  },
];

async function run() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  await withTransaction(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(918273645)');
    const { rows } = await c.query('SELECT id FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.id));

    for (const m of MIGRATIONS) {
      if (applied.has(m.id)) continue;
      console.log(`→ миграция ${m.id} (${m.name})`);
      await c.query(m.sql);
      await c.query('INSERT INTO schema_migrations (id, name) VALUES ($1, $2)', [m.id, m.name]);
    }
  });

  console.log('Схема актуальна.');
}

run()
  .then(() => pool.end())
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
