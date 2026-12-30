import { botStore, type BotUserChanges } from "./bot-store.server";
import { tg } from "./telegram-api.server";
import { writeMessageForPost } from "./ai-writer.server";
import { readWithAccount } from "./channel-reader.server";
import {
  accountErrorText,
  errorCode,
  dropSender,
  isSessionDead,
  openSender,
  startBotFor,
  startLogin,
  resendLoginCode,
  submitCode,
  submitPassword,
  type LoginResult,
} from "./userbot.server";
import {
  canAutoWrite,
  normalizeChannel,
  normalizePerson,
  parseChannelPosts,
  parseInvite,
  postMatches,
  targetsFor,
  writeLink,
  type ChannelPost,
} from "./channel-parser";

const MAX_CHANNELS_PER_USER = 10;
const MAX_POSTS_PER_RUN = 5;
const MAX_AUTO_TARGETS_PER_POST = 3;
const FETCH_BATCH = 6; // the server allows 6 outbound requests at once

async function fetchPosts(channel: string): Promise<ChannelPost[]> {
  const response = await fetch(`https://t.me/s/${channel}`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ChannelWatcher/1.0)" },
  });
  if (!response.ok) throw new Error(`Channel page answered ${response.status}`);
  return parseChannelPosts(await response.text(), channel);
}

async function sendPost(
  chatId: number,
  channel: string,
  post: ChannelPost,
  message: string,
  status: string[],
  remaining: string[],
) {
  const body = post.text ? post.text.slice(0, 3000) : "(matnsiz post)";
  const rows = remaining.slice(0, 8).map((target) => [
    { text: `✍️ ${target} ga yozish`, url: writeLink(target, message), style: "success" },
  ]);
  rows.push([{ text: "📄 Postni ochish", url: `https://t.me/${channel}/${post.id}`, style: "primary" }]);
  const footer = status.length ? `\n\n${status.join("\n")}` : "";
  await tg("sendMessage", {
    chat_id: chatId,
    text: `📢 @${channel}\n\n${body}${footer}`,
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: rows },
  });
}

export async function checkChannels(): Promise<{ checked: number; sent: number; written: number; failed: number }> {
  const store = botStore();
  const rows = await store.allChannels();
  if (!rows.length) return { checked: 0, sent: 0, written: 0, failed: 0 };

  // Each channel page is read once per run, however many people watch it.
  const names = [...new Set(rows.map((row) => row.username))];
  const postsByChannel = new Map<string, ChannelPost[]>();
  const viaAccount = new Set<string>();
  // A channel is read with the account of someone who watches it.
  const watchers = await store.getUsers([...new Set(rows.map((row) => row.chat_id))]);
  const sessions = new Map(watchers.flatMap((user) => (user.logged_in && user.session ? [[user.chat_id, user.session]] : [])));
  const readers = new Map<string, string>();
  for (const row of rows) {
    const session = sessions.get(row.chat_id);
    if (session && !readers.has(row.username)) readers.set(row.username, session);
  }
  const load = new Map<string, number>();
  for (const session of readers.values()) load.set(session, (load.get(session) ?? 0) + 1);
  let failed = 0;
  for (let index = 0; index < names.length; index += FETCH_BATCH) {
    await Promise.all(
      names.slice(index, index + FETCH_BATCH).map(async (name) => {
        try {
          const session = readers.get(name);
          const read = session ? await readWithAccount(session, name, load.get(session) ?? 1) : null;
          if (read) viaAccount.add(name);
          postsByChannel.set(name, read ?? (await fetchPosts(name)));
        } catch (error) {
          failed += 1;
          console.error(`Channel ${name} check failed`, error);
        }
      }),
    );
  }

  // Checks run every couple of seconds, so nothing more is read when no channel has a new post.
  const withNews = rows.filter((row) => postsByChannel.get(row.username)?.some((post) => post.id > row.last_post_id));
  if (!withNews.length) return { checked: names.length, sent: 0, written: 0, failed };
  const users = await store.getUsers([...new Set(withNews.map((row) => row.chat_id))]);
  let sent = 0;
  let written = 0;

  for (const user of users) {
    // Every person's posts are written from their own account, never someone else's.
    let auto = Boolean(user.logged_in && user.auto_send && user.session);
    let connection: Awaited<ReturnType<typeof openSender>> | null = null;
    try {
      for (const channel of withNews.filter((row) => row.chat_id === user.chat_id)) {
        const posts = postsByChannel.get(channel.username) ?? [];
        const fresh = posts.filter((post) => post.id > channel.last_post_id).slice(-MAX_POSTS_PER_RUN);
        for (const post of fresh) {
          // Mark the post as seen first: missing one message is better than writing to a person twice.
          await store.updateChannel(user.chat_id, channel.username, { last_post_id: post.id });
          if (!postMatches(post.text, channel.keyword)) continue;
          const age = () => (post.date ? `${((Date.now() - post.date) / 1000).toFixed(1)}s after publishing` : "age unknown");
          console.log(`Post ${channel.username}/${post.id} noticed ${age()} (${viaAccount.has(channel.username) ? "account" : "web"})`);
          const status: string[] = [];
          const remaining: string[] = [];
          let autoCount = 0;
          const targets = targetsFor(post, channel.fixed_target);
          // Prepare this person's sender while AI writes, not afterwards. Capture failures
          // immediately so a rejected connection never becomes an unhandled promise.
          const preparingSender: Promise<{ sender: Awaited<ReturnType<typeof openSender>> } | { error: unknown }> | null = auto && !connection && targets.some(canAutoWrite)
            ? openSender(user.session ?? "").then(
                (sender) => ({ sender }),
                (error: unknown) => ({ error }),
              )
            : null;
          // With AI on, the message is written for this post; the ready-made text is the fallback.
          let message = user.message_text;
          if (user.ai_enabled && targets.length) {
            const written = await writeMessageForPost(post.text, user.message_text);
            if (written) {
              message = written;
              status.push(`🤖 Xabar: ${written}`);
            } else {
              status.push("🤖 Sun'iy intellekt xabar yoza olmadi, tayyor xabaringiz ishlatildi.");
            }
          }

          if (preparingSender) {
            const prepared: { sender: Awaited<ReturnType<typeof openSender>> } | { error: unknown } = await preparingSender;
            if ("sender" in prepared) connection = prepared.sender;
            else console.error("Preparing Telegram sender failed", prepared.error);
          }

          // Say why nothing was written, so the person does not think the bot is broken.
          if (targets.some(canAutoWrite)) {
            if (!user.logged_in || !user.session)
              status.push(`❗ O'zim yoza olmadim: Telegram akkauntingiz ulanmagan. «${MENU.login}» tugmasini bosib ulang — keyin o'zim yozaman.`);
            else if (!user.auto_send)
              status.push(`❗ O'zim yozmadim: avto yozish o'chirilgan. «${MENU.auto}» tugmasidan yoqing.`);
          }

          for (const target of targets) {
            if (!auto || !canAutoWrite(target) || autoCount >= MAX_AUTO_TARGETS_PER_POST) {
              remaining.push(target);
              continue;
            }
            autoCount += 1;
            try {
              connection ??= await openSender(user.session ?? "");
              await connection.client.sendMessage(target, { message });
              written += 1;
              console.log(`Post ${channel.username}/${post.id} answered ${age()}`);
              status.push(`✅ ${target} ga akkauntingizdan yozildi`);
            } catch (error) {
              const code = errorCode(error);
              console.error(`Auto message to ${target} failed: ${code}`);
              remaining.push(target);
              status.push(`⚠️ ${target} ga yozilmadi: ${accountErrorText(code)}`);
              if (/connect|timeout|disconnected/i.test(code)) {
                await dropSender(user.session ?? "");
                connection = null;
              }
              if (isSessionDead(code)) {
                auto = false;
                await dropSender(user.session ?? "");
                connection = null;
                await store.updateUser(user.chat_id, { logged_in: false, session: null });
              } else if (/FLOOD/.test(code)) {
                auto = false; // stop for this run, try again next minute
              }
            }
          }

          try {
            await sendPost(user.chat_id, channel.username, post, message, status, remaining);
            sent += 1;
          } catch (error) {
            console.error(`Notify ${channel.username}/${post.id} failed`, error);
          }
        }
      }
    } catch (error) {
      console.error("Processing one person's channels failed", error);
    } finally {
      await connection?.close();
    }
  }
  return { checked: names.length, sent, written, failed };
}

// Opens the account connection of everyone who has auto-writing on, ahead of the next post.
export async function warmSenders(): Promise<void> {
  const store = botStore();
  const chatIds = [...new Set((await store.allChannels()).map((row) => row.chat_id))];
  if (!chatIds.length) return;
  for (const user of await store.getUsers(chatIds)) {
    if (!user.logged_in || !user.auto_send || !user.session) continue;
    await openSender(user.session).catch((error: unknown) =>
      console.error(`Opening an account connection failed: ${errorCode(error)}`),
    );
  }
}

const MENU = {
  add: "➕ Kanal qo‘shish",
  list: "📋 Kanallarim",
  text: "✍️ Xabar matni",
  ai: "🤖 Sun’iy intellekt",
  login: "🔑 Telegram hisobini ulash",
  auto: "⚡ Avtomatik xabar yuborish",
  status: "📊 Joriy holat",
  help: "❓ Foydalanish qo‘llanmasi",
  invite: "📨 Botga taklif yuborish", // admin only
} as const;

// Previously sent reply keyboards remain usable while people switch to the new wording.
const PREVIOUS_MENU: Record<string, keyof typeof MENU> = {
  "➕ Kanal qo'shish": "add",
  "🤖 Sun'iy intellekt": "ai",
  "🔑 Akkauntni ulash": "login",
  "⚡ Avto yozish": "auto",
  "📊 Holat": "status",
  "❓ Yordam": "help",
  "📨 Botga taklif": "invite",
};

// The admin is the owner of the bot (ADMIN_CHAT_IDS, comma separated); he alone can invite people to bots.
export function isAdmin(chatId: number): boolean {
  const ids = (process.env["ADMIN_CHAT_IDS"] ?? "").split(",").map((id) => Number(id.trim()));
  return ids.includes(chatId);
}

function keyboardFor(chatId: number) {
  const rows: { text: string; style: "primary" | "success" | "danger" }[][] = [
    [{ text: MENU.add, style: "success" }, { text: MENU.list, style: "primary" }],
    [{ text: MENU.text, style: "primary" }, { text: MENU.ai, style: "primary" }],
    [{ text: MENU.login, style: "success" }, { text: MENU.auto, style: "success" }],
    [{ text: MENU.status, style: "primary" }, { text: MENU.help, style: "primary" }],
  ];
  if (isAdmin(chatId)) rows.push([{ text: MENU.invite, style: "primary" }]);
  return { keyboard: rows, resize_keyboard: true, is_persistent: true };
}

const WELCOME = [
  "✨ AVTOMATIK XABARLAR • ASOSIY MENYU",
  "━━━━━━━━━━━━━━━━━━",
  "Assalomu alaykum! 👋",
  "Men kanallarni kuzatib, yangi post tushsa, undagi odamga sizning akkauntingizdan o'zim yozaman.",
  "",
  "🚀 ISHNI BOSHLASH • 4 OSON QADAM",
  `① ${MENU.login} — Telegram akkauntingizni ulang`,
  `② ${MENU.add} — kuzatiladigan kanalni yuboring`,
  `③ ${MENU.text} — odamga nima deb yozishni kiriting`,
  `④ ${MENU.ai} — har bir postga mos xabar yozish`,
  "",
  "━━━━━━━━━━━━━━━━━━",
  "Hammasi tayyor bo'lsa, boshqa hech narsa qilish shart emas — post tushishi bilan yozaman va sizga xabar beraman.",
].join("\n");

const CANCEL = "❌ Bekor qilish";
const SHARE_PHONE = "📱 Raqamimni yuborish";
const CODE_HELP =
  "Kodni raqamlari orasiga bo'sh joy qo'yib yozing, masalan: 1 2 3 4 5\n❗ Bo'sh joysiz yozsangiz, Telegram kodni bekor qiladi.";

const HELP = [
  "🧭 FOYDALANISH QO‘LLANMASI",
  "━━━━━━━━━━━━━━━━━━",
  "📡 KANALLAR VA XABARLAR",
  `${MENU.add} — ochiq kanal havolasini yuborasiz, men uni kuzataman`,
  `${MENU.list} — kanallaringizni ko‘rish, saralash so‘zini va qabul qiluvchini belgilash yoki kanalni olib tashlash`,
  `${MENU.text} — odamga yoziladigan tayyor xabar`,
  `${MENU.ai} — yoqilsa, postni o'qib, unga mos xabarni post tilida o'zim yozaman`,
  "",
  "⚙️ TELEGRAM HISOBI VA BOSHQARUV",
  `${MENU.login} — shaxsiy akkauntingizni ulash yoki uzish`,
  `${MENU.auto} — o'chirilsa, o'zim yozmayman, faqat sizga tugma yuboraman`,
  `${MENU.status} — hozir nima yoqilgan, nima yo'q`,
].join("\n");

type Chat = { id?: number; type?: string };
export type Update = {
  message?: { message_id?: number; text?: string; chat?: Chat; contact?: { phone_number: string; user_id?: number } };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat?: Chat };
    from?: { id?: number; first_name?: string; username?: string };
  };
};
type Buttons = { text: string; callback_data?: string; url?: string }[][];

// Native Telegram colors; callback data and actions are left unchanged.
function coloredButtons(buttons: Buttons) {
  return buttons.map((row) => row.map((button) => ({
    ...button,
    style: /^(logout$|del:|ai:off$|auto:off$|inv:n:)/.test(button.callback_data ?? "")
      ? "danger"
      : /^(ai:on$|auto:on$|inv:y:)/.test(button.callback_data ?? "") ? "success" : "primary",
  })));
}

export async function handleUpdate(update: Update): Promise<void> {
  const callback = update.callback_query;
  const chat = callback ? callback.message?.chat : update.message?.chat;
  const chatId = chat?.id;
  const text = update.message?.text?.trim();
  if (callback) await tg("answerCallbackQuery", { callback_query_id: callback.id }).catch(() => undefined);
  if (!chatId || chat?.type !== "private") return;
  const contact = update.message?.contact;
  if (!callback && !text && !contact) return;

  // Plain replies keep the menu at the bottom; replies with their own buttons carry those instead.
  const reply = (message: string, buttons?: Buttons) =>
    tg("sendMessage", {
      chat_id: chatId,
      text: message,
      link_preview_options: { is_disabled: true },
      reply_markup: buttons ? { inline_keyboard: coloredButtons(buttons) } : keyboardFor(chatId),
    });

  const store = botStore();
  // Anyone who writes to the bot gets their own settings, channels and account; nothing is shared.
  await store.ensureUser(chatId);
  const user = await store.getUser(chatId);
  if (!user) {
    await reply("Xatolik yuz berdi, birozdan keyin qayta urinib ko'ring.");
    return;
  }
  const setUser = (values: BotUserChanges) => store.updateUser(chatId, values);
  const wait = (action: string | null) => setUser({ pending_action: action });
  const hasChannel = (channel: string) => store.hasChannel(chatId, channel);

  const showAi = (on: boolean) =>
    reply(
      on
        ? "🤖 Sun’iy intellekt yoqilgan.\nHar bir postni o‘qib, unga mos xabarni post tilida yozaman. «Xabar matni»ga yozganingiz menga yo‘l-yo‘riq bo‘ladi."
        : "🤖 Sun’iy intellekt o‘chirilgan.\n«Xabar matni»dagi tayyor xabaringiz yuboriladi.",
      [[on ? { text: "⏸ O‘chirish", callback_data: "ai:off" } : { text: "✅ Yoqish", callback_data: "ai:on" }]],
    );
  const showAuto = (on: boolean) =>
    reply(
      on
        ? "⚡ Avtomatik xabar yuborish yoqilgan.\nYangi post kelganda, undagi odamga Telegram hisobingizdan xabar yuboraman."
        : "⚡ Avtomatik xabar yuborish o‘chirilgan.\nYangi post kelganda, sizga xabar yuborish tugmasini ko‘rsataman.",
      [[on ? { text: "⏸ O‘chirish", callback_data: "auto:off" } : { text: "✅ Yoqish", callback_data: "auto:on" }]],
    );
  // The account is connected inside this chat: phone number, then the code Telegram sends, then the
  // two-step password if there is one. No web page and no link are involved.
  const showLogin = async () => {
    if (user.logged_in) {
      await reply("🔑 Telegram hisobingiz ulangan.", [[{ text: "Telegram hisobini uzish", callback_data: "logout" }]]);
      return;
    }
    await wait("login_phone");
    await tg("sendMessage", {
      chat_id: chatId,
      text: `🔑 Telegram hisobini ulash — 1-qadam\n\nPastdagi «${SHARE_PHONE}» tugmasini bosing yoki raqamingizni yozing (masalan: +998901234567).`,
      reply_markup: {
        keyboard: [[{ text: SHARE_PHONE, request_contact: true, style: "success" }], [{ text: CANCEL, style: "danger" }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      },
    });
  };
  // What the person typed during login (code, password) is removed from the chat once it is read.
  const forget = async () => {
    const messageId = update.message?.message_id;
    if (messageId) await tg("deleteMessage", { chat_id: chatId, message_id: messageId }).catch(() => undefined);
  };
  const loginStep = async (result: LoginResult) => {
    if (!result.ok) {
      if (result.restart) {
        await wait(null);
        await reply(`❌ ${result.error}\n\n«${MENU.login}» tugmasini bosib, boshidan boshlang.`);
      } else await reply(`❌ ${result.error} Qayta yozib ko'ring.`);
    } else if (result.next === "code") {
      await wait("login_code");
      await reply(
        `🔑 2-qadam\n\n${result.delivery === "app" ? "Kodni boshqa qurilmangizdagi Telegram ilovasining «Telegram» chatidan tekshiring; SMS kutmang." : "Telegram kod so'rovini qabul qildi. SMS va Telegramdagi xizmat xabarlarini tekshiring; yetib kelganini men tekshira olmayman."}\n\n${CODE_HELP}`,
        [[{ text: "🔄 Tasdiqlash kodini qayta so‘rash", callback_data: "login:resend" }]],
      );
    } else if (result.next === "password") {
      await wait("login_password");
      await reply("🔑 3-qadam\n\nAkkauntingizda ikki bosqichli parol bor. Parolni shu yerga yozing — o'qigach, xabaringizni o'chirib tashlayman.");
    } else {
      await wait(null);
      await reply(
        "✅ Akkauntingiz ulandi! Endi kuzatilayotgan kanallarga post tushsa, undagi odamga sizning nomingizdan o'zim yozaman.",
      );
    }
  };
  const loginPhone = async (value: string) => {
    const digits = value.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      await reply("Raqamni tushunmadim. Davlat kodi bilan to'liq yozing, masalan: +998901234567");
      return;
    }
    await reply("⏳ Kod so'ralyapti...");
    await loginStep(await startLogin(chatId, `+${digits}`));
  };
  const loginCode = async (value: string) => {
    const digits = value.replace(/\D/g, "");
    await forget();
    if (digits.length < 4 || digits.length > 8) {
      await reply(`Bu kodga o'xshamadi.\n\n${CODE_HELP}`);
      return;
    }
    await loginStep(await submitCode(chatId, digits));
  };
  const loginPassword = async (value: string) => {
    await forget();
    await loginStep(await submitPassword(chatId, value.slice(0, 256)));
  };
  const logout = async () => {
    if (user.session) await dropSender(user.session);
    await setUser({ session: null, logged_in: false, phone: null, phone_code_hash: null, login_token: null });
    await reply("Akkaunt uzildi. Telegram sozlamalarida Qurilmalar bo'limidan ham seansni yopib qo'ying.");
  };
  const showText = async () => {
    await wait("text");
    await reply(`✍️ Hozirgi xabar:\n${user.message_text}\n\nO'zgartirish uchun yangi matnni shu yerga yozib yuboring.`);
  };
  const saveText = async (value: string) => {
    const message = value.slice(0, 500);
    await setUser({ message_text: message, pending_action: null, updated_at: new Date().toISOString() });
    await reply(`✅ Xabar saqlandi:\n${message}`);
  };
  const showChannels = async () => {
    const data = await store.channelsOf(chatId);
    if (!data.length) {
      await reply(`Hali kanal qo'shilmagan. «${MENU.add}» tugmasini bosing.`);
      return;
    }
    for (const row of data) {
      await reply(
        `📢 @${row.username}\nQaysi postlarga: ${row.keyword ? `"${row.keyword}" so'zi borlariga` : "har bir postga"}\nKimga yoziladi: ${row.fixed_target ?? "postdagi odamga"}`,
        [
          [
            { text: "🔎 Saralash so‘zi", callback_data: `kw:${row.username}` },
            { text: "👤 Qabul qiluvchi", callback_data: `to:${row.username}` },
            { text: "🗑 Kanalni olib tashlash", callback_data: `del:${row.username}` },
          ],
        ],
      );
    }
  };
  const showStatus = async () => {
    const count = await store.countChannels(chatId);
    await reply(
      [
        "📊 BOTNING JORIY HOLATI",
        "━━━━━━━━━━━━━━━━━━",
        `🔑 Telegram hisobi: ${user.logged_in ? "ulangan ✅" : "ulanmagan ❌"}`,
        `⚡ Avtomatik xabar yuborish: ${user.auto_send ? "yoqilgan ✅" : "o‘chirilgan ❌"}`,
        `🤖 Sun’iy intellekt: ${user.ai_enabled ? "yoqilgan ✅" : "o‘chirilgan ❌"}`,
        `📡 Kanallar: ${count} ta`,
        "",
        "━━━━━━━━━━━━━━━━━━",
        `✍️ XABAR MATNI\n${user.message_text}`,
        ...(user.logged_in ? [] : ["", `O'zim yozishim uchun «${MENU.login}» tugmasini bosing.`]),
      ].join("\n"),
    );
  };
  const setKeyword = async (channel: string, value: string | null) => {
    const keyword = value ? value.slice(0, 200) : null;
    await store.updateChannel(chatId, channel, { keyword });
    await wait(null);
    await reply(
      keyword
        ? `✅ @${channel}: endi faqat "${keyword}" so'zi bor postlarga yozaman.`
        : `✅ @${channel}: endi har bir yangi postga yozaman.`,
    );
  };
  const setTarget = async (channel: string, value: string | null) => {
    const person = value ? normalizePerson(value) : null;
    if (value && !person) {
      await reply("Odamni tushunmadim. Uning @nomini yoki t.me havolasini yuboring.");
      return;
    }
    await store.updateChannel(chatId, channel, { fixed_target: person });
    await wait(null);
    await reply(
      person
        ? `✅ @${channel}: post tushsa, ${person} ga yozaman.`
        : `✅ @${channel}: post tushsa, postdagi odamga yozaman.`,
    );
  };
  // The admin invites everyone who connected an account to press Start on a bot. Nothing is pressed
  // here: each person gets the question and Start is pressed from their account only after their "yes".
  const sendInvite = async (input: string) => {
    const invite = parseInvite(input);
    if (!invite) {
      await reply(
        "Botni tushunmadim. Bot @nomini yuboring (nomi «bot» bilan tugaydi), kerak bo'lsa bo'sh joydan keyin start so'zi: @somebot ref123",
      );
      return;
    }
    await wait(null);
    const people = await store.loggedInUsers();
    const id = await store.createInvite(invite.bot, invite.param, chatId, people.map((person) => person.chat_id));
    const question = [
      "📨 BOTNI ISHGA TUSHIRISH TAKLIFI",
      "",
      `Admin sizning akkauntingizdan ${invite.bot} botiga Start bosishni so'ramoqda${invite.param ? ` (start so'zi: ${invite.param})` : ""}.`,
      "",
      "Faqat «Roziman» tugmasini bossangiz, bot ishga tushiriladi (Start bosiladi). Agar u qo‘shimcha ma’lumot so‘rasa, uning suhbatida o‘zingiz davom ettirasiz. Rozilik bermasangiz, hech narsa bajarilmaydi.",
    ].join("\n");
    let delivered = 0;
    for (const person of people) {
      try {
        await tg("sendMessage", {
          chat_id: person.chat_id,
          text: question,
          reply_markup: {
            inline_keyboard: coloredButtons([[
              { text: "✅ Roziman", callback_data: `inv:y:${id}` },
              { text: "❌ Rad etish", callback_data: `inv:n:${id}` },
            ]]),
          },
        });
        delivered += 1;
      } catch (error) {
        console.error(`Invitation to ${person.chat_id} not delivered`, error);
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    await reply(`📨 ${invite.bot} uchun taklif ${delivered} kishiga yuborildi (Telegram hisobini ulaganlar: ${people.length}). Kim «Roziman» tugmasini bossa, sizga xabar beraman.`);
  };
  const answerInvite = async (value: string) => {
    if (callback?.from?.id !== chatId) return;
    const [answer = "", rawId = ""] = value.split(":");
    const id = Number(rawId);
    const invite = Number.isInteger(id) ? await store.getInvite(id) : null;
    if (!invite || (answer !== "y" && answer !== "n")) {
      await reply("Bu taklif topilmadi.");
      return;
    }
    // The answer is stored first, so a second tap never presses Start twice.
    if (!(await store.answerInvite(id, chatId, answer === "y" ? "yes" : "no"))) {
      await reply("Bu taklifga allaqachon javob bergansiz.");
      return;
    }
    const who = callback?.from?.username ? `@${callback.from.username}` : (callback?.from?.first_name ?? String(chatId));
    if (answer === "n") {
      await reply(`Yaxshi, ${invite.bot_username} botiga Start bosilmadi.`);
      await tg("sendMessage", { chat_id: invite.created_by, text: `❌ ${who} ${invite.bot_username} uchun rad etdi.` }).catch(() => undefined);
      return;
    }
    if (!user.logged_in || !user.session) {
      await reply(`Akkauntingiz ulanmagan, shuning uchun Start bosa olmadim. «${MENU.login}» tugmasi bilan ulang.`);
      return;
    }
    await reply(`⏳ ${invite.bot_username} botiga Start bosilyapti...`);
    const result = await startBotFor(user.session, invite.bot_username, invite.start_param);
    if (result.ok) {
      await reply(
        `✅ ${invite.bot_username} botiga akkauntingizdan Start bosildi.${result.reply ? `\n\nBot javobi:\n${result.reply}` : ""}\n\nBotning keyingi so'rovlari bo'lsa, uning chatida o'zingiz davom ettirasiz.`,
      );
      await tg("sendMessage", { chat_id: invite.created_by, text: `✅ ${who} ${invite.bot_username} botiga Start bosdi.` }).catch(() => undefined);
    } else {
      if (result.sessionDead) await store.updateUser(chatId, { logged_in: false, session: null });
      await reply(`⚠️ Start bosilmadi: ${result.error}.`);
      await tg("sendMessage", { chat_id: invite.created_by, text: `⚠️ ${who} uchun ${invite.bot_username} ga Start bosilmadi: ${result.error}.` }).catch(() => undefined);
    }
  };
  const removeChannel = async (channel: string) => {
    await store.removeChannel(chatId, channel);
    await reply(`🗑 @${channel} olib tashlandi.`);
  };
  const addChannel = async (input: string) => {
    const channel = normalizeChannel(input);
    if (!channel) {
      await reply("Bu kanalga o'xshamadi. Kanal havolasini (t.me/kanal) yoki @nomini yuboring.");
      return;
    }
    const count = await store.countChannels(chatId);
    if (count >= MAX_CHANNELS_PER_USER) {
      await wait(null);
      await reply(`Eng ko'pi ${MAX_CHANNELS_PER_USER} ta kanal kuzatiladi. Avval «${MENU.list}»dan birortasini o'chiring.`);
      return;
    }
    const posts = await fetchPosts(channel).catch(() => []);
    const last = posts[posts.length - 1];
    if (!last) {
      await reply(`@${channel} topilmadi yoki u yopiq kanal. Men faqat ochiq kanallarni ko'ra olaman. Boshqa kanal yuboring.`);
      return;
    }
    // The word a person already filters by is remembered: a new channel starts with it too.
    const keyword = (await store.channelsOf(chatId)).filter((row) => row.keyword && row.username !== channel).pop()?.keyword ?? null;
    await store.addChannel(chatId, channel, last.id);
    if (keyword) await store.updateChannel(chatId, channel, { keyword });
    await wait(null);
    await reply(
      keyword
        ? `✅ @${channel} qo'shildi. Avvalgi kanalingizdagidek, faqat "${keyword}" so'zi bor postlarga yozaman va shu yerga xabar beraman.\n\nSo'zni o'zgartirish yoki aniq bir odam uchun: «${MENU.list}»`
        : `✅ @${channel} qo'shildi. Yangi post tushsa, undagi odamga yozaman va shu yerga xabar beraman.\n\nFaqat ma'lum so'zli postlar yoki aniq bir odam uchun: «${MENU.list}»`,
    );
    if (!user.logged_in)
      await reply(`❗ Telegram akkauntingiz hali ulanmagan, shuning uchun hozircha o'zim yoza olmayman. «${MENU.login}» tugmasini bosing.`);
  };

  if (callback) {
    const data = callback.data ?? "";
    const colon = data.indexOf(":");
    const action = colon < 0 ? data : data.slice(0, colon);
    const value = colon < 0 ? "" : data.slice(colon + 1);
    if (action === "login" && value === "resend") {
      if (callback.from?.id !== chatId || user.pending_action !== "login_code" || user.logged_in) return;
      await reply("⏳ Kod qayta so'ralyapti...");
      await loginStep(await resendLoginCode(chatId));
      return;
    }
    if (action === "ai" || action === "auto") {
      const on = value === "on";
      await setUser(action === "ai" ? { ai_enabled: on } : { auto_send: on });
      await (action === "ai" ? showAi(on) : showAuto(on));
      return;
    }
    if (action === "logout") {
      await logout();
      return;
    }
    if (action === "inv") {
      await answerInvite(value);
      return;
    }
    const channel = normalizeChannel(value);
    if (!channel || !(await hasChannel(channel))) {
      await reply("Bu kanal ro'yxatingizda yo'q.");
      return;
    }
    if (action === "kw") {
      await wait(`keyword:${channel}`);
      await reply(`🔎 @${channel}: qaysi so'z bor postlarga yozay? So'zni shu yerga yozib yuboring.`, [
        [{ text: "Barcha postlarga javob berish", callback_data: `kwall:${channel}` }],
      ]);
    } else if (action === "to") {
      await wait(`target:${channel}`);
      await reply(`👤 @${channel}: post tushsa kimga yozay? Odamning @nomini shu yerga yozib yuboring.`, [
        [{ text: "Postdagi odamga xabar yuborish", callback_data: `topost:${channel}` }],
      ]);
    } else if (action === "kwall") await setKeyword(channel, null);
    else if (action === "topost") await setTarget(channel, null);
    else if (action === "del") await removeChannel(channel);
    return;
  }
  const pending = user.pending_action ?? "";
  if (contact) {
    // Only the person's own number, shared with the button, starts a login.
    if (pending === "login_phone" && contact.user_id === chatId) await loginPhone(contact.phone_number);
    return;
  }
  if (!text) return;
  if (text === CANCEL) {
    await wait(null);
    await reply("Bekor qilindi.");
    return;
  }

  // Menu buttons
  const menuAction = (Object.keys(MENU) as (keyof typeof MENU)[]).find((key) => MENU[key] === text) ?? PREVIOUS_MENU[text];
  if (menuAction) {
    if (menuAction !== "text" && menuAction !== "add" && user.pending_action) await wait(null);
    if (menuAction === "invite") {
      if (!isAdmin(chatId)) await reply(HELP);
      else {
        await wait("invite_bot");
        await reply(
          "📨 Qaysi botni ishga tushirish uchun taklif yuboramiz? Botning @nomini yuboring. Zarur bo‘lsa, bo‘sh joydan keyin boshlash kodini yozing: @somebot ref123\n\nHar bir hisob egasidan rozilik so‘raladi. Bot faqat «Roziman» tugmasini bosganlarning hisobidan ishga tushiriladi.",
        );
      }
    } else if (menuAction === "add") {
      await wait("channel");
      await reply("➕ Kuzatiladigan ochiq kanalning havolasini (t.me/kanal) yoki @nomini shu yerga yuboring.");
    } else if (menuAction === "list") await showChannels();
    else if (menuAction === "text") await showText();
    else if (menuAction === "ai") await showAi(user.ai_enabled);
    else if (menuAction === "login") await showLogin();
    else if (menuAction === "auto") await showAuto(user.auto_send);
    else if (menuAction === "status") await showStatus();
    else await reply(HELP);
    return;
  }

  // A password may begin with "/", so it is read before commands.
  if (pending === "login_password") {
    await loginPassword(text);
    return;
  }

  // Typed commands still work for people who prefer them.
  if (text.startsWith("/")) {
    const [command = "", ...rest] = text.split(/\s+/);
    const argument = text.slice(command.length).trim();
    const name = command.toLowerCase().replace(/@.*$/, "");
    const flag = (rest[0] ?? "").toLowerCase();
    if (user.pending_action) await wait(null);
    if (name === "/start") await reply(WELCOME);
    else if (name === "/help") await reply(HELP);
    else if (name === "/login") await showLogin();
    else if (name === "/logout") await logout();
    else if (name === "/list") await showChannels();
    else if (name === "/status") await showStatus();
    else if (name === "/taklif" && isAdmin(chatId)) await sendInvite(argument);
    else if (name === "/add") await addChannel(rest[0] ?? "");
    else if (name === "/text") await (argument ? saveText(argument) : showText());
    else if (name === "/ai" || name === "/auto") {
      const on = flag === "on" ? true : flag === "off" ? false : null;
      if (on !== null) await setUser(name === "/ai" ? { ai_enabled: on } : { auto_send: on });
      const state = on ?? (name === "/ai" ? user.ai_enabled : user.auto_send);
      await (name === "/ai" ? showAi(state) : showAuto(state));
    } else if (name === "/soz" || name === "/odam" || name === "/del") {
      const channel = normalizeChannel(rest[0] ?? "");
      const value = argument.slice((rest[0] ?? "").length).trim();
      if (!channel || !(await hasChannel(channel))) await reply(`Bu kanal ro'yxatingizda yo'q. «${MENU.list}» tugmasini bosing.`);
      else if (name === "/soz") await setKeyword(channel, value || null);
      else if (name === "/odam") await setTarget(channel, value || null);
      else await removeChannel(channel);
    } else await reply(`Bu buyruqni bilmayman. Pastdagi tugmalardan foydalaning.\n\n${HELP}`);
    return;
  }

  // Free text: the answer to what the bot last asked for.
  if (pending === "text") await saveText(text);
  else if (pending === "invite_bot" && isAdmin(chatId)) await sendInvite(text);
  else if (pending === "login_phone") await loginPhone(text);
  else if (pending === "login_code") await loginCode(text);
  else if (pending.startsWith("keyword:")) await setKeyword(pending.slice(8), text);
  else if (pending.startsWith("target:")) await setTarget(pending.slice(7), text);
  else if (pending === "channel" || normalizeChannel(text)) await addChannel(text);
  else await reply(`Tushunmadim. Pastdagi tugmalardan birini bosing.\n\n${HELP}`);
}
