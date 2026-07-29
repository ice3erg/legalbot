import { InlineKeyboard } from 'grammy';
import { config, isAdmin } from './config.js';
import { texts } from './texts.js';
import * as repo from './repo.js';
import { fmtDateWithWeekday, fmtFull, fmtTime } from './time.js';

export function mainMenu(ctx) {
  const kb = new InlineKeyboard()
    .text('📅 Записаться на консультацию', 'book')
    .row()
    .text('🗂 Мои записи', 'my');
  if (isAdmin(ctx.from.id)) kb.row().text('⚙️ Панель управления', 'a:menu');
  return kb;
}

async function notifyAdmins(api, text, keyboard) {
  for (const id of config.adminIds) {
    try {
      await api.sendMessage(id, text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      console.error(`Не удалось уведомить админа ${id}:`, err.message);
    }
  }
}

export function registerClientFlow(bot) {
  bot.command('start', async (ctx) => {
    ctx.session.step = null;
    ctx.session.draft = {};
    await repo.upsertClient(ctx.from);
    await ctx.reply(texts.welcome, { parse_mode: 'HTML', reply_markup: mainMenu(ctx) });
  });

  bot.command('menu', async (ctx) => {
    ctx.session.step = null;
    await ctx.reply(texts.menuAgain, { reply_markup: mainMenu(ctx) });
  });

  bot.callbackQuery('menu', async (ctx) => {
    ctx.session.step = null;
    ctx.session.draft = {};
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(texts.welcome, {
      parse_mode: 'HTML',
      reply_markup: mainMenu(ctx),
    });
  });

  /* --- выбор дня --- */
  bot.callbackQuery('book', async (ctx) => {
    await ctx.answerCallbackQuery();
    const client = await repo.upsertClient(ctx.from);

    if (client.blocked) return ctx.editMessageText(texts.blocked);

    const existing = await repo.activeBooking(client.id);
    if (existing) {
      return ctx.editMessageText(
        `${texts.alreadyBooked}\n\nВаша запись: <b>${fmtFull(existing.starts_at)}</b>`,
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().text('🗂 Мои записи', 'my').row().text('← Назад', 'menu'),
        },
      );
    }

    const days = await repo.freeDays();
    if (!days.length) {
      return ctx.editMessageText(texts.noSlots, {
        reply_markup: new InlineKeyboard().text('← Назад', 'menu'),
      });
    }

    const kb = new InlineKeyboard();
    days.forEach((key, i) => {
      kb.text(fmtDateWithWeekday(key), `day:${key}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row().text('← Назад', 'menu');

    await ctx.editMessageText('Выберите день:', { reply_markup: kb });
  });

  /* --- выбор времени --- */
  bot.callbackQuery(/^day:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const key = ctx.match[1];
    const slots = await repo.freeSlotsOfDay(key);

    if (!slots.length) {
      return ctx.editMessageText('В этот день свободных окон уже нет.', {
        reply_markup: new InlineKeyboard().text('← К выбору дня', 'book'),
      });
    }

    const kb = new InlineKeyboard();
    slots.forEach((s, i) => {
      kb.text(fmtTime(s.starts_at), `slot:${s.id}`);
      if (i % 3 === 2) kb.row();
    });
    kb.row().text('← К выбору дня', 'book');

    await ctx.editMessageText(
      `<b>${fmtDateWithWeekday(key)}</b>\nВремя указано по ${config.tzLabel}. Длительность — ${config.durationMin} мин.`,
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  /* --- анкета --- */
  bot.callbackQuery(/^slot:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const client = await repo.getClient(ctx.from.id);
    ctx.session.draft = { slotId: Number(ctx.match[1]) };
    ctx.session.step = 'name';

    const kb = new InlineKeyboard();
    if (client?.name) kb.text(`Оставить «${client.name}»`, 'reuse:name').row();
    kb.text('✕ Отменить', 'menu');

    await ctx.editMessageText(texts.askName, { parse_mode: 'HTML', reply_markup: kb });
  });

  bot.callbackQuery('reuse:name', async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!ctx.session.draft?.slotId) {
      return ctx.editMessageText('Эта запись устарела. Начните заново.', {
        reply_markup: mainMenu(ctx),
      });
    }
    const client = await repo.getClient(ctx.from.id);
    ctx.session.draft.name = client?.name || ctx.from.first_name || 'Клиент';
    ctx.session.step = 'contact';
    await ctx.editMessageText(texts.askContact, {
      parse_mode: 'HTML',
      reply_markup: contactKeyboard(ctx),
    });
  });

  bot.callbackQuery('reuse:contact', async (ctx) => {
    await ctx.answerCallbackQuery();
    const client = await repo.getClient(ctx.from.id);
    ctx.session.draft.contact =
      client?.contact || (ctx.from.username ? `@${ctx.from.username}` : '—');
    ctx.session.step = 'question';
    await ctx.editMessageText(texts.askQuestion, {
      parse_mode: 'HTML',
      reply_markup: new InlineKeyboard().text('✕ Отменить', 'menu'),
    });
  });

  bot.on('message:text', async (ctx, next) => {
    const step = ctx.session.step;
    if (!['name', 'contact', 'question'].includes(step)) return next();

    const value = ctx.message.text.trim();

    if (step === 'name') {
      if (value.length < 2 || value.length > 60) {
        return ctx.reply('Имя должно быть от 2 до 60 символов. Попробуйте ещё раз.');
      }
      ctx.session.draft.name = value;
      ctx.session.step = 'contact';
      return ctx.reply(texts.askContact, {
        parse_mode: 'HTML',
        reply_markup: contactKeyboard(ctx),
      });
    }

    if (step === 'contact') {
      if (value.length < 4 || value.length > 80) {
        return ctx.reply('Похоже на опечатку. Укажите телефон или @username.');
      }
      ctx.session.draft.contact = value;
      ctx.session.step = 'question';
      return ctx.reply(texts.askQuestion, {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('✕ Отменить', 'menu'),
      });
    }

    // question
    if (value.length < 10) {
      return ctx.reply('Опишите ситуацию чуть подробнее — хотя бы одним предложением.');
    }
    ctx.session.draft.question = value.slice(0, 1500);
    ctx.session.step = null;

    const client = await repo.upsertClient(ctx.from);
    const d = ctx.session.draft;

    const existing = await repo.activeBooking(client.id);
    if (existing) {
      ctx.session.draft = {};
      return ctx.reply(texts.alreadyBooked, { reply_markup: mainMenu(ctx) });
    }

    const booking = await repo.createBooking({
      slotId: d.slotId,
      clientId: client.id,
      name: d.name,
      contact: d.contact,
      question: d.question,
    });

    ctx.session.draft = {};

    if (!booking) {
      return ctx.reply(texts.slotTaken, {
        reply_markup: new InlineKeyboard().text('📅 Выбрать другое время', 'book'),
      });
    }

    await ctx.reply(
      [
        '✅ <b>Вы записаны!</b>',
        '',
        `🗓 ${fmtFull(booking.starts_at)}`,
        `⏱ ${config.durationMin} минут`,
        '',
        'Юрист свяжется с вами для подтверждения и обсуждения оплаты.',
        'Ссылку на встречу пришлём в этот чат перед консультацией.',
        '',
        '<i>Напомним за сутки и за час до начала.</i>',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: mainMenu(ctx) },
    );

    await notifyAdmins(
      ctx.api,
      [
        '🔔 <b>Новая запись</b>',
        '',
        `🗓 ${fmtFull(booking.starts_at)}`,
        `👤 ${escapeHtml(booking.name)}`,
        `📞 ${escapeHtml(booking.contact)}`,
        ctx.from.username ? `💬 @${ctx.from.username}` : '',
        '',
        `<b>Вопрос:</b>\n${escapeHtml(booking.question)}`,
      ]
        .filter(Boolean)
        .join('\n'),
      new InlineKeyboard().text('Открыть запись', `a:b:${booking.id}`),
    );
  });

  /* --- мои записи --- */
  bot.callbackQuery('my', async (ctx) => {
    await ctx.answerCallbackQuery();
    const client = await repo.upsertClient(ctx.from);
    const booking = await repo.activeBooking(client.id);

    if (!booking) {
      return ctx.editMessageText('У вас пока нет активных записей.', {
        reply_markup: new InlineKeyboard().text('📅 Записаться', 'book').row().text('← Назад', 'menu'),
      });
    }

    const hoursLeft = (new Date(booking.starts_at) - Date.now()) / 3600000;
    const kb = new InlineKeyboard();
    if (hoursLeft > config.cancelLockHours) kb.text('✕ Отменить запись', `cancel:${booking.id}`).row();
    kb.text('← Назад', 'menu');

    await ctx.editMessageText(
      [
        '<b>Ваша запись</b>',
        '',
        `🗓 ${fmtFull(booking.starts_at)}`,
        `⏱ ${config.durationMin} минут`,
        '',
        hoursLeft > config.cancelLockHours
          ? `<i>Отменить можно не позднее чем за ${config.cancelLockHours} ч до начала.</i>`
          : '<i>Отмена через бота уже недоступна — напишите юристу напрямую.</i>',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^cancel:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText('Точно отменить запись?', {
      reply_markup: new InlineKeyboard()
        .text('Да, отменить', `cancelyes:${ctx.match[1]}`)
        .row()
        .text('Нет, оставить', 'my'),
    });
  });

  bot.callbackQuery(/^cancelyes:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const booking = await repo.cancelBooking(Number(ctx.match[1]), 'client');

    if (!booking) {
      return ctx.editMessageText('Запись уже была отменена.', { reply_markup: mainMenu(ctx) });
    }

    await ctx.editMessageText('Запись отменена. Будем рады видеть вас снова.', {
      reply_markup: mainMenu(ctx),
    });

    await notifyAdmins(
      ctx.api,
      `❌ <b>Клиент отменил запись</b>\n\n🗓 ${fmtFull(booking.starts_at)}\n👤 ${escapeHtml(
        booking.name,
      )}`,
    );
  });
}

function contactKeyboard(ctx) {
  const kb = new InlineKeyboard();
  if (ctx.from.username) kb.text(`Использовать @${ctx.from.username}`, 'reuse:contact').row();
  kb.text('✕ Отменить', 'menu');
  return kb;
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export { notifyAdmins };
