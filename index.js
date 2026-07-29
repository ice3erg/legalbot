import { Bot, GrammyError, HttpError, session } from 'grammy';
import { config } from './config.js';
import { pool } from './db.js';
import { initialSession, pgSessionStorage } from './session-store.js';
import { registerClientFlow, mainMenu } from './client-flow.js';
import { registerAdminFlow } from './admin-flow.js';
import { startJobs } from './jobs.js';

const bot = new Bot(config.botToken, {
  client: { apiRoot: config.apiRoot },
});

bot.use(
  session({
    initial: initialSession,
    getSessionKey: (ctx) => ctx.from?.id?.toString(),
    storage: pgSessionStorage,
  }),
);

registerClientFlow(bot);
registerAdminFlow(bot);

// всё, что не попало в сценарии
bot.on('message', async (ctx) => {
  await ctx.reply('Воспользуйтесь меню ниже 👇', { reply_markup: mainMenu(ctx) });
});

bot.catch((err) => {
  const e = err.error;
  if (e instanceof GrammyError) console.error('Ошибка Telegram:', e.description);
  else if (e instanceof HttpError) console.error('Сеть недоступна:', e);
  else console.error('Необработанная ошибка:', e);
});

async function main() {
  await bot.api.setMyCommands([
    { command: 'start', description: 'Записаться на консультацию' },
    { command: 'menu', description: 'Главное меню' },
  ]);

  const stopJobs = startJobs(bot);

  const shutdown = async () => {
    console.log('Останавливаюсь…');
    stopJobs();
    await bot.stop();
    await pool.end();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  console.log('Бот запущен.');
  await bot.start();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
