// The bot as one long-running process (Railway): `bun src/railway/main.ts`.
// It reads Telegram updates by long polling and checks the channels every couple of seconds itself,
// so it needs no public URL, no webhook and no scheduler. Never import this file from the app.
import { setBotStore } from "../lib/bot-store.server";
import { tg } from "../lib/telegram-api.server";
import { checkChannels, handleUpdate, warmSenders, type Update } from "../lib/telegram.server";
import { keepConnectionsOpen } from "../lib/userbot.server";
import { createPgStore } from "./pg-store";

// A post has to be answered within a second or two, before someone else takes the offer.
const CHECK_EVERY_MS = Math.max(1000, Number(process.env["CHECK_EVERY_MS"]) || 1500);
const SLOW_DOWN_MS = 15_000; // after a channel page refuses, so the address is not blocked
const WARM_EVERY_MS = 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const missing = ["TELEGRAM_BOT_TOKEN", "DATABASE_URL", "TELEGRAM_API_ID", "TELEGRAM_API_HASH"].filter(
  (name) => !process.env[name],
);
if (missing.length) {
  console.error(`Missing variables: ${missing.join(", ")}`);
  process.exit(1);
}

const store = await createPgStore(process.env["DATABASE_URL"] ?? "");
setBotStore(store);
keepConnectionsOpen();

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    stopping = true;
    void store.close().finally(() => process.exit(0));
  });
}

// One person's messages are handled in order; different people do not wait for each other.
const queues = new Map<number, Promise<void>>();
function enqueue(update: Update) {
  const chatId = update.message?.chat?.id ?? update.callback_query?.message?.chat?.id ?? 0;
  const next = (queues.get(chatId) ?? Promise.resolve())
    .then(() => handleUpdate(update))
    .catch((error: unknown) => console.error("Telegram update failed", error))
    .finally(() => {
      if (queues.get(chatId) === next) queues.delete(chatId);
    });
  queues.set(chatId, next);
}

async function readUpdates() {
  // Polling and a webhook cannot be on together; this also takes the bot over from any older host.
  await tg("deleteWebhook", { drop_pending_updates: false });
  const me = await tg<{ username?: string }>("getMe");
  console.log(`Bot @${me.username ?? "?"} is running`);
  let offset = 0;
  while (!stopping) {
    try {
      const updates = await tg<(Update & { update_id: number })[]>("getUpdates", {
        offset,
        timeout: 25,
        allowed_updates: ["message", "callback_query"],
      });
      for (const update of updates) {
        offset = update.update_id + 1;
        enqueue(update);
      }
    } catch (error) {
      console.error("Reading updates failed", error);
      await sleep(3000);
    }
  }
}

async function watchChannels() {
  while (!stopping) {
    const started = Date.now();
    let pause = CHECK_EVERY_MS;
    try {
      const result = await checkChannels();
      if (result.sent || result.written) console.log("Channels checked", result);
      if (result.failed) pause = SLOW_DOWN_MS;
    } catch (error) {
      console.error("Channel check failed", error);
      pause = SLOW_DOWN_MS;
    }
    await sleep(Math.max(300, pause - (Date.now() - started)));
  }
}

async function keepSendersWarm() {
  while (!stopping) {
    await warmSenders().catch((error: unknown) => console.error("Warming connections failed", error));
    await sleep(WARM_EVERY_MS);
  }
}

await Promise.all([readUpdates(), watchChannels(), keepSendersWarm()]);
