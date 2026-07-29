import { InlineKeyboard } from 'grammy';
import { config, isAdmin } from './config.js';
import { adminHelp } from './texts.js';
import * as repo from './repo.js';
import { escapeHtml } from './client-flow.js';
import {
  WEEKDAYS,
  fmtDateWithWeekday,
  fmtFull,
  fmtTime,
  parseTimes,
  shiftKey,
  todayKey,
} from './time.js';

const adminMenu = () =>
  new InlineKeyboard()
    .text('📋 Записи', 'a:list')
    .text('🗓 Расписание', 'a:sched')
    .row()
    .text('➕ Добавить окна', 'a:add')
    .row()
    .text('🔁 Шаблон недели', 'a:tpl')
    .row()
    .text('🚫 Закрыть день', 'a:close')
    .row()
    .text('📢 Пост в канал', 'a:post')
    .row()
    .text('← В обычное меню', 'menu');

function dayPicker(prefix, days = 14) {
  const kb = new InlineKeyboard();
  let key = todayKey();
  for (let i = 0; i < days; i++) {
    kb.text(fmtDateWithWeekday(key), `${prefix}:${key}`);
    if (i % 2 === 1) kb.row();
    key = shiftKey(key, 1);
  }
  kb.row().text('← Назад', 'a:menu');
  return kb;
}

export function registerAdminFlow(bot) {
  // отсекаем всех, кроме владелицы
  bot.callbackQuery(/^a:/, async (ctx, next) => {
    if (!isAdmin(ctx.from.id)) return ctx.answerCallbackQuery({ text: 'Недоступно', show_alert: true });
    return next();
  });

  bot.command('admin', async (ctx) => {
    if (!isAdmin(ctx.from.id)) return;
    ctx.session.step = null;
    await ctx.reply(adminHelp, { parse_mode: 'HTML', reply_markup: adminMenu() });
  });

  bot.callbackQuery('a:menu', async (ctx) => {
    ctx.session.step = null;
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(adminHelp, { parse_mode: 'HTML', reply_markup: adminMenu() });
  });

  /* ---------- список записей ---------- */
  bot.callbackQuery('a:list', async (ctx) => {
    await ctx.answerCallbackQuery();
    const rows = await repo.upcomingBookings();

    if (!rows.length) {
      return ctx.editMessageText('Активных записей нет.', {
        reply_markup: new InlineKeyboard().text('← Назад', 'a:menu'),
      });
    }

    const kb = new InlineKeyboard();
    for (const b of rows) {
      kb.text(`${fmtDateWithWeekday(b.starts_at)} ${fmtTime(b.starts_at)} — ${b.name}`, `a:b:${b.id}`).row();
    }
    kb.text('← Назад', 'a:menu');

    await ctx.editMessageText(`<b>Ближайшие записи</b> (${rows.length})`, {
      parse_mode: 'HTML',
      reply_markup: kb,
    });
  });

  bot.callbackQuery(/^a:b:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const b = await repo.getBooking(Number(ctx.match[1]));
    if (!b) return ctx.editMessageText('Запись не найдена.', { reply_markup: adminMenu() });

    const statusMap = {
      booked: '🟢 активна',
      done: '✅ проведена',
      cancelled: '❌ отменена',
      no_show: '⚠️ не пришёл',
    };

    const kb = new InlineKeyboard();
    if (b.status === 'booked') {
      kb.text('✅ Проведена', `a:done:${b.id}`).text('⚠️ Не пришёл', `a:noshow:${b.id}`).row();
      kb.text('❌ Отменить запись', `a:cancel:${b.id}`).row();
    }
    kb.text('← К списку', 'a:list');

    await ctx.editMessageText(
      [
        `<b>Запись #${b.id}</b> — ${statusMap[b.status]}`,
        '',
        `🗓 ${fmtFull(b.starts_at)}`,
        `👤 ${escapeHtml(b.name)}`,
        `📞 ${escapeHtml(b.contact)}`,
        '',
        `<b>Вопрос:</b>\n${escapeHtml(b.question)}`,
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^a:done:(\d+)$/, async (ctx) => {
    await repo.markBooking(Number(ctx.match[1]), 'done');
    await ctx.answerCallbackQuery({ text: 'Отмечено как проведённая' });
    await showBooking(ctx, Number(ctx.match[1]));
  });

  bot.callbackQuery(/^a:noshow:(\d+)$/, async (ctx) => {
    await repo.markBooking(Number(ctx.match[1]), 'no_show');
    await ctx.answerCallbackQuery({ text: 'Отмечено: клиент не пришёл' });
    await showBooking(ctx, Number(ctx.match[1]));
  });

  bot.callbackQuery(/^a:cancel:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const b = await repo.cancelBooking(Number(ctx.match[1]), 'admin');
    if (!b) return ctx.editMessageText('Запись уже неактивна.', { reply_markup: adminMenu() });

    try {
      await ctx.api.sendMessage(
        b.tg_id,
        `❌ Ваша запись на <b>${fmtFull(b.starts_at)}</b> отменена юристом.\n\nВы можете выбрать другое время в боте.`,
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().text('📅 Выбрать время', 'book'),
        },
      );
    } catch (err) {
      console.error('Не удалось уведомить клиента:', err.message);
    }

    await ctx.editMessageText('Запись отменена, клиент уведомлён. Окно снова свободно.', {
      reply_markup: new InlineKeyboard().text('← К списку', 'a:list'),
    });
  });

  /* ---------- расписание ---------- */
  bot.callbackQuery('a:sched', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText('Какой день посмотреть?', { reply_markup: dayPicker('a:sched') });
  });

  bot.callbackQuery(/^a:sched:(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const key = ctx.match[1];
    const slots = await repo.slotsOfDay(key);

    if (!slots.length) {
      return ctx.editMessageText(`<b>${fmtDateWithWeekday(key)}</b>\n\nОкон нет.`, {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard()
          .text('➕ Добавить окна', `a:add:${key}`)
          .row()
          .text('← Назад', 'a:sched'),
      });
    }

    const lines = slots.map((s) =>
      s.status === 'booked'
        ? `🔴 ${fmtTime(s.starts_at)} — ${escapeHtml(s.client_name || 'занято')}`
        : `🟢 ${fmtTime(s.starts_at)} — свободно`,
    );

    const kb = new InlineKeyboard();
    for (const s of slots.filter((x) => x.status === 'free')) {
      kb.text(`🗑 ${fmtTime(s.starts_at)}`, `a:delslot:${key}:${s.id}`);
    }
    kb.row().text('➕ Добавить окна', `a:add:${key}`).row().text('← Назад', 'a:sched');

    await ctx.editMessageText(
      `<b>${fmtDateWithWeekday(key)}</b> (${config.tzLabel})\n\n${lines.join('\n')}\n\n<i>Кнопки ниже удаляют свободные окна.</i>`,
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^a:delslot:(\d{4}-\d{2}-\d{2}):(\d+)$/, async (ctx) => {
    const key = ctx.match[1];
    const ok = await repo.deleteSlot(Number(ctx.match[2]));
    await ctx.answerCallbackQuery({ text: ok ? 'Окно удалено' : 'Окно уже занято' });
    await renderDay(ctx, key);
  });

  /* ---------- добавление окон ---------- */
  bot.callbackQuery('a:add', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText('В какой день добавить окна?', { reply_markup: dayPicker('a:add') });
  });

  bot.callbackQuery(/^a:add:(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    ctx.session.step = 'admin_add_times';
    ctx.session.draft = { key: ctx.match[1] };
    await ctx.editMessageText(
      [
        `<b>${fmtDateWithWeekday(ctx.match[1])}</b>`,
        '',
        'Пришлите время начала консультаций одним сообщением, через пробел:',
        '<code>10:00 12:00 15:30</code>',
        '',
        `<i>Длительность каждой — ${config.durationMin} мин, время по ${config.tzLabel}.</i>`,
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('✕ Отмена', 'a:menu') },
    );
  });

  /* ---------- шаблон недели ---------- */
  bot.callbackQuery('a:tpl', async (ctx) => {
    await ctx.answerCallbackQuery();
    const tpl = await repo.getTemplate();
    const kb = new InlineKeyboard();
    for (let wd = 1; wd <= 7; wd++) {
      const times = tpl[wd] || [];
      kb.text(`${WEEKDAYS[wd]}: ${times.length ? times.join(' ') : '—'}`, `a:tpl:${wd}`).row();
    }
    kb.text('🔄 Раскатать на месяц вперёд', 'a:tplapply').row().text('← Назад', 'a:menu');

    await ctx.editMessageText(
      [
        '<b>Шаблон недели</b>',
        '',
        'Окна из шаблона создаются автоматически на месяц вперёд — не нужно каждый раз добавлять вручную.',
        '',
        'Нажмите на день, чтобы задать время.',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: kb },
    );
  });

  bot.callbackQuery(/^a:tpl:([1-7])$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const wd = Number(ctx.match[1]);
    ctx.session.step = 'admin_tpl_times';
    ctx.session.draft = { weekday: wd };
    await ctx.editMessageText(
      [
        `<b>${WEEKDAYS[wd][0].toUpperCase()}${WEEKDAYS[wd].slice(1)}</b>`,
        '',
        'Пришлите время через пробел: <code>10:00 12:00 15:30</code>',
        'Чтобы очистить день — отправьте <code>-</code>',
      ].join('\n'),
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('✕ Отмена', 'a:tpl') },
    );
  });

  bot.callbackQuery('a:tplapply', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Создаю окна…' });
    const { created } = await repo.applyTemplate();
    await ctx.editMessageText(
      `Готово. Новых окон создано: <b>${created}</b>.\n\n<i>Существующие и занятые окна не тронуты.</i>`,
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('← Назад', 'a:tpl') },
    );
  });

  /* ---------- закрыть день ---------- */
  bot.callbackQuery('a:close', async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      'Какой день закрыть?\n\n<i>Удалятся все свободные окна. Уже записанные клиенты останутся — их нужно отменить вручную.</i>',
      { parse_mode: 'HTML', reply_markup: dayPicker('a:close') },
    );
  });

  bot.callbackQuery(/^a:close:(\d{4}-\d{2}-\d{2})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const { removed, keptBooked } = await repo.closeDay(ctx.match[1]);
    await ctx.editMessageText(
      [
        `<b>${fmtDateWithWeekday(ctx.match[1])}</b>`,
        '',
        `Удалено свободных окон: <b>${removed}</b>`,
        keptBooked ? `⚠️ Остались записи: <b>${keptBooked}</b> — отмените их в разделе «Записи».` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('← Назад', 'a:menu') },
    );
  });


  /* ---------- пост в канал с кнопкой ---------- */
  const postText = () =>
    [
      '⚖️ <b>Консультация адвоката</b>',
      '',
      'Разберём вашу ситуацию и найдём решение.',
      '',
      '📍 Приём:',
      '• онлайн — из любой точки',
      '• в офисе: г. Брянск, бул. Гагарина 23, БЦ Галерея, 6 этаж, оф. 613',
      '',
      `💼 Стоимость — <b>${config.price}</b>`,
      '',
      'Выберите удобное время в боте — это займёт минуту.',
    ].join('\n');

  bot.callbackQuery('a:post', async (ctx) => {
    await ctx.answerCallbackQuery();

    if (!config.channel) {
      return ctx.editMessageText(
        'Канал не настроен.\n\nДобавьте переменную <code>CHANNEL</code> со значением вида <code>@username_канала</code> и перезапустите бота.',
        { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('← Назад', 'a:menu') },
      );
    }

    await ctx.editMessageText(
      `${postText()}\n\n———\n<i>Так пост будет выглядеть в канале ${escapeHtml(config.channel)}. Под ним появится кнопка записи.</i>`,
      {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard()
          .text('📢 Опубликовать', 'a:postsend')
          .row()
          .text('← Назад', 'a:menu'),
      },
    );
  });

  bot.callbackQuery('a:postsend', async (ctx) => {
    await ctx.answerCallbackQuery({ text: 'Публикую…' });

    try {
      const sent = await ctx.api.sendMessage(config.channel, postText(), {
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: '📅 Записаться на консультацию',
                url: `https://t.me/${ctx.me.username}?start=1`,
              },
            ],
          ],
        },
      });

      await ctx.editMessageText(
        `✅ Пост опубликован.\n\n<i>Осталось закрепить его в канале: долгое нажатие на пост → «Закрепить».</i>`,
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard()
            .text('📌 Закрепить автоматически', `a:postpin:${sent.message_id}`)
            .row()
            .text('← В панель', 'a:menu'),
        },
      );
    } catch (err) {
      await ctx.editMessageText(
        `Не получилось опубликовать.\n\n<code>${escapeHtml(err.description || err.message)}</code>\n\n<i>Проверьте, что бот — администратор канала с правом публикации, и что CHANNEL указан верно.</i>`,
        { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('← Назад', 'a:menu') },
      );
    }
  });

  bot.callbackQuery(/^a:postpin:(\d+)$/, async (ctx) => {
    try {
      await ctx.api.pinChatMessage(config.channel, Number(ctx.match[1]));
      await ctx.answerCallbackQuery({ text: 'Закреплено' });
      await ctx.editMessageText('✅ Пост опубликован и закреплён.', {
        reply_markup: new InlineKeyboard().text('← В панель', 'a:menu'),
      });
    } catch (err) {
      await ctx.answerCallbackQuery({
        text: 'Нет права закреплять — закрепите вручную',
        show_alert: true,
      });
    }
  });

  /* ---------- ввод времени текстом ---------- */
  bot.on('message:text', async (ctx, next) => {
    const step = ctx.session.step;
    if (!['admin_add_times', 'admin_tpl_times'].includes(step)) return next();
    if (!isAdmin(ctx.from.id)) return next();

    const input = ctx.message.text.trim();

    if (step === 'admin_tpl_times' && (input === '-' || input === '—')) {
      await repo.setTemplateDay(ctx.session.draft.weekday, []);
      ctx.session.step = null;
      return ctx.reply('День очищен в шаблоне.', {
        reply_markup: new InlineKeyboard().text('← К шаблону', 'a:tpl'),
      });
    }

    const { times, bad } = parseTimes(input);
    if (!times.length) {
      return ctx.reply('Не разобрал время. Формат: <code>10:00 12:00 15:30</code>', {
        parse_mode: 'HTML',
      });
    }

    if (step === 'admin_add_times') {
      const { key } = ctx.session.draft;
      const { created, skipped } = await repo.addSlots(key, times);
      ctx.session.step = null;
      return ctx.reply(
        [
          `<b>${fmtDateWithWeekday(key)}</b>`,
          `Добавлено окон: <b>${created}</b>`,
          skipped ? `Пропущено (уже были): ${skipped}` : '',
          bad.length ? `Не понял: ${bad.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard()
            .text('🗓 Посмотреть день', `a:sched:${key}`)
            .row()
            .text('← В панель', 'a:menu'),
        },
      );
    }

    // admin_tpl_times
    const wd = ctx.session.draft.weekday;
    await repo.setTemplateDay(wd, times);
    const { created } = await repo.applyTemplate();
    ctx.session.step = null;
    return ctx.reply(
      `<b>${WEEKDAYS[wd]}</b>: ${times.join(' ')}\n\nОкон создано вперёд: <b>${created}</b>`,
      { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('← К шаблону', 'a:tpl') },
    );
  });
}

async function showBooking(ctx, id) {
  const b = await repo.getBooking(id);
  if (!b) return;
  const statusMap = {
    booked: '🟢 активна',
    done: '✅ проведена',
    cancelled: '❌ отменена',
    no_show: '⚠️ не пришёл',
  };
  await ctx.editMessageText(
    [
      `<b>Запись #${b.id}</b> — ${statusMap[b.status]}`,
      '',
      `🗓 ${fmtFull(b.starts_at)}`,
      `👤 ${escapeHtml(b.name)}`,
      `📞 ${escapeHtml(b.contact)}`,
      '',
      `<b>Вопрос:</b>\n${escapeHtml(b.question)}`,
    ].join('\n'),
    { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('← К списку', 'a:list') },
  );
}

async function renderDay(ctx, key) {
  const slots = await repo.slotsOfDay(key);
  const lines = slots.length
    ? slots.map((s) =>
        s.status === 'booked'
          ? `🔴 ${fmtTime(s.starts_at)} — ${escapeHtml(s.client_name || 'занято')}`
          : `🟢 ${fmtTime(s.starts_at)} — свободно`,
      )
    : ['Окон нет.'];

  const kb = new InlineKeyboard();
  for (const s of slots.filter((x) => x.status === 'free')) {
    kb.text(`🗑 ${fmtTime(s.starts_at)}`, `a:delslot:${key}:${s.id}`);
  }
  kb.row().text('➕ Добавить окна', `a:add:${key}`).row().text('← Назад', 'a:sched');

  await ctx.editMessageText(`<b>${fmtDateWithWeekday(key)}</b> (${config.tzLabel})\n\n${lines.join('\n')}`, {
    parse_mode: 'HTML',
    reply_markup: kb,
  });
}
