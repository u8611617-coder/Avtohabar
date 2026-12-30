// A person's own Telegram account (not the bot). On a request-bound server every request opens its
// own connection and closes it; the long-running process keeps senders open (openSender).

import { botStore } from "./bot-store.server";

type Connection = Awaited<ReturnType<typeof openClient>>;

// A long-running host (Railway) keeps each person's connection open, so a message leaves at once
// instead of waiting for a new connection. Request-bound servers leave this off.
let keepOpen = false;
const kept = new Map<string, Promise<Connection>>();
export function keepConnectionsOpen() {
  keepOpen = true;
}

export async function openSender(session: string): Promise<Connection> {
  if (!keepOpen) return openClient(session);
  let pending = kept.get(session);
  if (!pending) {
    pending = openClient(session, true);
    kept.set(session, pending);
    pending.catch(() => kept.delete(session));
  }
  const connection = await pending;
  return { ...connection, close: async () => undefined };
}

// After a failed send the connection is opened again next time.
export async function dropSender(session: string) {
  const pending = kept.get(session);
  if (!pending) return;
  kept.delete(session);
  await pending.then((connection) => connection.close()).catch(() => undefined);
}

export async function openClient(session: string, reconnect = false) {
  const apiId = Number(process.env["TELEGRAM_API_ID"]);
  const apiHash = process.env["TELEGRAM_API_HASH"];
  if (!apiId || !apiHash) throw new Error("TELEGRAM_API_ID / TELEGRAM_API_HASH are not configured");
  // Loaded inside the call: the library must not run at module scope on the server.
  const [{ TelegramClient, Api }, { StringSession }, { LogLevel }] = await Promise.all([
    import("telegram"),
    import("telegram/sessions"),
    import("telegram/extensions/Logger"),
  ]);
  const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
    connectionRetries: reconnect ? 5 : 2,
    autoReconnect: reconnect,
  });
  client.setLogLevel(LogLevel.ERROR);
  await client.connect();
  return {
    client,
    Api,
    apiId,
    apiHash,
    save: () => client.session.save() as unknown as string,
    close: async () => {
      try {
        await client.destroy();
      } catch (error) {
        console.error("Closing Telegram connection failed", error);
      }
    },
  };
}

export function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "errorMessage" in error && typeof error.errorMessage === "string") {
    return error.errorMessage;
  }
  return error instanceof Error ? error.message : String(error);
}

export function isSessionDead(code: string): boolean {
  return /AUTH_KEY_UNREGISTERED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/.test(code);
}

export function accountErrorText(code: string): string {
  if (isSessionDead(code)) return "akkaunt uzilib qolgan, «Akkauntni ulash» tugmasi bilan qayta ulang";
  if (/PEER_FLOOD/.test(code)) return "Telegram akkauntingizni notanishlarga yozishdan vaqtincha chekladi";
  if (/FLOOD/.test(code)) return "juda ko'p urinish, Telegram kutishni so'rayapti";
  if (/USERNAME_NOT_OCCUPIED|USERNAME_INVALID|No user has|Cannot find any entity/i.test(code)) return "bunday foydalanuvchi topilmadi";
  if (/PRIVACY|WRITE_FORBIDDEN|USER_IS_BLOCKED|PREMIUM/.test(code)) return "bu odam notanishlardan xabar qabul qilmaydi";
  if (/PHONE_NUMBER_INVALID/.test(code)) return "telefon raqam noto'g'ri";
  if (/PHONE_NUMBER_BANNED/.test(code)) return "bu raqam Telegramda bloklangan";
  if (/PHONE_CODE_INVALID/.test(code)) return "kod noto'g'ri";
  if (/PHONE_CODE_EXPIRED/.test(code)) return "kod eskirgan yoki Telegram uni bekor qildi";
  if (/PASSWORD_HASH_INVALID/.test(code)) return "parol noto'g'ri";
  if (/API_ID_INVALID/.test(code)) return "akkaunt ulash kalitlari noto'g'ri sozlangan";
  if (/TELEGRAM_API_ID|TELEGRAM_API_HASH/.test(code)) return "akkaunt ulash kalitlari hali kiritilmagan";
  if (/connect|timeout|disconnected|network/i.test(code)) return "Telegramga ulanish bo'lmadi, birozdan keyin qayta urinib ko'ring";
  return "xatolik yuz berdi";
}

export type LoginResult =
  | { ok: true; next: "code"; delivery: "app" | "other" }
  | { ok: true; next: "password" | "done" }
  // restart: the code can no longer be used, so the person must begin again from the phone number.
  | { ok: false; error: string; restart: boolean };

// The login is driven from the person's own bot chat, so the chat id says whose account it is.
function accountFor(chatId: number) {
  return botStore().getUser(chatId);
}

const NO_PHONE: LoginResult = { ok: false, error: "Avval telefon raqamni yuboring.", restart: true };

async function finishLogin(chatId: number, session: string) {
  await botStore().updateUser(chatId, {
    session,
    logged_in: true,
    phone_code_hash: null,
    login_token: null,
    login_token_expires_at: null,
    updated_at: new Date().toISOString(),
  });
}

export async function startLogin(chatId: number, phone: string): Promise<LoginResult> {
  let connection: Connection | null = null;
  try {
    connection = await openClient("");
    const { phoneCodeHash, isCodeViaApp } = await connection.client.sendCode(
      { apiId: connection.apiId, apiHash: connection.apiHash },
      phone,
    );
    await botStore().updateUser(chatId, {
      session: connection.save(),
      phone,
      phone_code_hash: phoneCodeHash,
      logged_in: false,
    });
    return { ok: true, next: "code", delivery: isCodeViaApp ? "app" : "other" };
  } catch (error) {
    const code = errorCode(error);
    console.error(`sendCode failed: ${code}`);
    return { ok: false, error: `Kod yuborilmadi: ${accountErrorText(code)}.`, restart: true };
  } finally {
    await connection?.close();
  }
}

// Reuse the same authorization key and phone-code hash; starting over invalidates the old code.
export async function resendLoginCode(chatId: number): Promise<LoginResult> {
  const account = await accountFor(chatId);
  if (!account?.session || !account.phone || !account.phone_code_hash || account.logged_in) return NO_PHONE;
  let connection: Connection | null = null;
  try {
    connection = await openClient(account.session);
    const sent = await connection.client.invoke(new connection.Api.auth.ResendCode({
      phoneNumber: account.phone,
      phoneCodeHash: account.phone_code_hash,
    }));
    if (sent instanceof connection.Api.auth.SentCodeSuccess) {
      await finishLogin(chatId, connection.save());
      return { ok: true, next: "done" };
    }
    await botStore().updateUser(chatId, { session: connection.save(), phone_code_hash: sent.phoneCodeHash });
    return { ok: true, next: "code", delivery: sent.type instanceof connection.Api.auth.SentCodeTypeApp ? "app" : "other" };
  } catch (error) {
    const code = errorCode(error);
    console.error(`resendCode failed: ${code}`);
    return { ok: false, error: `Kod qayta so'ralmadi: ${accountErrorText(code)}.`, restart: /PHONE_CODE_EXPIRED|AUTH_RESTART|AUTH_KEY_UNREGISTERED/.test(code) };
  } finally {
    await connection?.close();
  }
}

export async function submitCode(chatId: number, phoneCode: string): Promise<LoginResult> {
  const account = await accountFor(chatId);
  if (!account?.session || !account.phone || !account.phone_code_hash) return NO_PHONE;
  let connection: Connection | null = null;
  try {
    connection = await openClient(account.session);
    await connection.client.invoke(
      new connection.Api.auth.SignIn({
        phoneNumber: account.phone,
        phoneCodeHash: account.phone_code_hash,
        phoneCode,
      }),
    );
    await finishLogin(chatId, connection.save());
    return { ok: true, next: "done" };
  } catch (error) {
    const code = errorCode(error);
    if (/SESSION_PASSWORD_NEEDED/.test(code)) return { ok: true, next: "password" };
    console.error(`signIn failed: ${code}`);
    return {
      ok: false,
      error: `Kirib bo'lmadi: ${accountErrorText(code)}.`,
      restart: !/PHONE_CODE_INVALID/.test(code),
    };
  } finally {
    await connection?.close();
  }
}

export async function submitPassword(chatId: number, password: string): Promise<LoginResult> {
  const account = await accountFor(chatId);
  if (!account?.session) return NO_PHONE;
  let connection: Connection | null = null;
  try {
    connection = await openClient(account.session);
    const { computeCheck } = await import("telegram/Password");
    const current = await connection.client.invoke(new connection.Api.account.GetPassword());
    await connection.client.invoke(
      new connection.Api.auth.CheckPassword({ password: await computeCheck(current, password) }),
    );
    await finishLogin(chatId, connection.save());
    return { ok: true, next: "done" };
  } catch (error) {
    const code = errorCode(error);
    console.error(`checkPassword failed: ${code}`);
    return {
      ok: false,
      error: `Kirib bo'lmadi: ${accountErrorText(code)}.`,
      restart: !/PASSWORD_HASH_INVALID/.test(code),
    };
  } finally {
    await connection?.close();
  }
}

export type StartResult = { ok: true; reply: string | null } | { ok: false; error: string; sessionDead: boolean };

// Presses Start on a bot from this person's own account. Called only after that person said yes.
export async function startBotFor(session: string, bot: string, param: string | null): Promise<StartResult> {
  let connection: Awaited<ReturnType<typeof openSender>> | null = null;
  try {
    connection = await openSender(session);
    const { client } = connection;
    const entity = await client.getEntity(bot);
    if (!("bot" in entity) || entity.bot !== true) return { ok: false, error: `${bot} bot emas`, sessionDead: false };
    await client.sendMessage(entity, { message: param ? `/start ${param}` : "/start" });
    // Give the bot a moment to answer so the person can see what it said.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const [last] = await client.getMessages(entity, { limit: 1 });
    return { ok: true, reply: last && !last.out && last.message ? last.message.slice(0, 600) : null };
  } catch (error) {
    const code = errorCode(error);
    console.error(`Start on ${bot} failed: ${code}`);
    if (/connect|timeout|disconnected/i.test(code)) await dropSender(session);
    return { ok: false, error: accountErrorText(code), sessionDead: isSessionDead(code) };
  } finally {
    await connection?.close();
  }
}
