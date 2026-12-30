// Reads a channel's newest posts through a connected account. The public web page (t.me/s) can show
// a post long after it was published; the account sees it at once. Returns null when no account can
// read right now, so the caller uses the web page.
import { postsFromMessages, type AccountMessage, type ChannelPost } from "./channel-parser";
import { dropSender, errorCode, isSessionDead, openSender } from "./userbot.server";

const READ_TIMEOUT_MS = 3000;
const PAUSE_AFTER_ERROR_MS = 60_000;
const SPACING_MS = 700; // per channel one account reads, so Telegram does not ask it to wait

const paused = new Map<string, number>(); // session or session+channel -> not before
const lastRead = new Map<string, { at: number; posts: ChannelPost[] }>();

export async function readWithAccount(
  session: string,
  channel: string,
  channelsOnAccount: number,
): Promise<ChannelPost[] | null> {
  const key = `${session} ${channel}`;
  const now = Date.now();
  if ((paused.get(session) ?? 0) > now || (paused.get(key) ?? 0) > now) return null;
  const last = lastRead.get(key);
  if (last && now - last.at < SPACING_MS * channelsOnAccount) return last.posts;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let connection: Awaited<ReturnType<typeof openSender>> | null = null;
  try {
    const read = async () => {
      connection = await openSender(session);
      return connection.client.getMessages(channel, { limit: 20 });
    };
    const messages = await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), READ_TIMEOUT_MS);
      }),
    ]);
    const posts = postsFromMessages(messages as unknown as AccountMessage[], channel);
    lastRead.set(key, { at: now, posts });
    return posts;
  } catch (error) {
    const code = errorCode(error);
    console.error(`Reading ${channel} with an account failed: ${code}; using the web page`);
    // A limit or a dead session concerns the whole account; anything else only this channel.
    const wholeAccount = isSessionDead(code) || /FLOOD|timeout|connect/i.test(code);
    paused.set(wholeAccount ? session : key, Date.now() + PAUSE_AFTER_ERROR_MS);
    if (isSessionDead(code) || /connect|disconnected/i.test(code)) await dropSender(session);
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    await (connection as Awaited<ReturnType<typeof openSender>> | null)?.close();
  }
}
