import 'dotenv/config';

function req(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Не задана переменная окружения ${name}`);
  return v;
}

export const config = {
  botToken: req('BOT_TOKEN'),
  databaseUrl: req('DATABASE_URL'),

  // Telegram ID владелицы (можно несколько через запятую)
  adminIds: (process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number),

  // Часовой пояс, в котором показываются все времена
  tz: process.env.TZ_DISPLAY || 'Europe/Moscow',
  tzLabel: process.env.TZ_LABEL || 'МСК',

  price: process.env.PRICE || '5 000 ₽',
  durationMin: Number(process.env.DURATION_MIN || 60),

  // За сколько часов до консультации нельзя отменять самому
  cancelLockHours: Number(process.env.CANCEL_LOCK_HOURS || 6),

  // На сколько дней вперёд шаблон недели раскатывает окна
  templateHorizonDays: Number(process.env.TEMPLATE_HORIZON_DAYS || 28),

  // Канал для публикации поста: @username или числовой ID вида -100...
  channel: process.env.CHANNEL || '',

  // Опциональный прокси для api.telegram.org (если VPS блокирует)
  apiRoot: process.env.TELEGRAM_API_ROOT || 'https://api.telegram.org',
};

export const isAdmin = (id) => config.adminIds.includes(Number(id));
