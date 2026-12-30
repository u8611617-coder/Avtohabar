// Pure helpers that read a public channel preview page (t.me/s/<name>) and build "write to" links.

export type ChannelPost = {
  id: number;
  text: string;
  targets: string[]; // "@username" or "+998901234567"
  date?: number; // when it was published, milliseconds
};

const RESERVED = new Set(["s", "joinchat", "addstickers", "share", "iv", "proxy", "socks", "addlist"]);
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

export function normalizeChannel(input: string): string | null {
  let value = input.trim();
  value = value.replace(/^https?:\/\//i, "").replace(/^(t\.me|telegram\.me)\//i, "");
  value = value.replace(/^s\//i, "").replace(/^@/, "");
  value = value.split(/[/?#\s]/)[0] ?? "";
  if (!USERNAME.test(value) || RESERVED.has(value.toLowerCase())) return null;
  return value.toLowerCase();
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim();
}

export function extractTargets(segmentHtml: string, text: string, channel: string): string[] {
  const found: string[] = [];
  const add = (value: string) => {
    if (!found.some((item) => item.toLowerCase() === value.toLowerCase())) found.push(value);
  };
  const addUser = (name: string) => {
    if (!USERNAME.test(name)) return;
    const lower = name.toLowerCase();
    if (lower === channel.toLowerCase() || RESERVED.has(lower)) return;
    add(`@${name}`);
  };

  for (const match of segmentHtml.matchAll(/href="(?:https?:\/\/)?(?:t|telegram)\.me\/([A-Za-z0-9_]+)(?:\?[^"]*)?"/g)) {
    if (match[1]) addUser(match[1]);
  }
  for (const match of segmentHtml.matchAll(/tg:\/\/resolve\?domain=([A-Za-z0-9_]+)/g)) {
    if (match[1]) addUser(match[1]);
  }
  for (const match of text.matchAll(/(?:^|[^A-Za-z0-9_])@([A-Za-z][A-Za-z0-9_]{3,31})/g)) {
    if (match[1]) addUser(match[1]);
  }
  for (const match of text.replace(/[\s\-()]/g, "").matchAll(/\+?998\d{9}/g)) {
    add(`+${match[0].replace(/^\+/, "")}`);
  }
  return found;
}

export function parseChannelPosts(html: string, channel: string): ChannelPost[] {
  const posts: ChannelPost[] = [];
  const segments = html.split("tgme_widget_message_wrap").slice(1);
  for (const raw of segments) {
    const idMatch = /data-post="[^"/]+\/(\d+)"/.exec(raw);
    if (!idMatch?.[1]) continue;
    // A reply ("taken") quotes the post it answers; the quote is not this post's text or contact.
    const segment = raw.replace(/<a class="tgme_widget_message_reply[\s\S]*?<\/a>/g, "");
    const textMatch = /class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(segment);
    const text = textMatch?.[1] ? htmlToText(textMatch[1]) : "";
    const time = /<time[^>]*datetime="([^"]+)"/.exec(segment)?.[1];
    posts.push({
      id: Number(idMatch[1]),
      text,
      targets: extractTargets(segment, text, channel),
      ...(time ? { date: Date.parse(time) } : {}),
    });
  }
  return posts.sort((a, b) => a.id - b.id);
}

export function writeLink(target: string, message: string): string {
  const handle = target.startsWith("@") ? target.slice(1) : target;
  return `https://t.me/${handle}?text=${encodeURIComponent(message)}`;
}

// Only people can be written to automatically: bots and phone numbers stay as buttons for the owner.
export function canAutoWrite(target: string): boolean {
  return target.startsWith("@") && !/bot$/i.test(target);
}

// A channel with a keyword reacts only to posts that contain it (letter case ignored).
export function postMatches(text: string, keyword: string | null): boolean {
  const wanted = keyword?.trim().toLowerCase();
  return !wanted || text.toLowerCase().includes(wanted);
}

// A person the owner chose for the channel replaces whoever the post links to.
export function targetsFor(post: ChannelPost, fixedTarget: string | null): string[] {
  return fixedTarget ? [fixedTarget] : post.targets;
}

export function normalizePerson(input: string): string | null {
  const name = normalizeChannel(input);
  return name ? `@${name}` : null;
}

// "/taklif @somebot ref_1": the bot to press Start on and an optional start word. Telegram allows
// only letters, digits, "_" and "-" (up to 64) in a start word, and only bot names end with "bot".
export function parseInvite(input: string): { bot: string; param: string | null } | null {
  const [first = "", second, ...rest] = input.trim().split(/\s+/);
  const name = normalizeChannel(first);
  if (!name || !name.endsWith("bot") || rest.length) return null;
  if (second !== undefined && !/^[A-Za-z0-9_-]{1,64}$/.test(second)) return null;
  return { bot: `@${name}`, param: second ?? null };
}

// A message as the account reads it from Telegram (only the fields used here).
export type AccountMessage = {
  id: number;
  className: string;
  message?: string;
  date: number; // seconds
  groupedId?: { toString(): string } | undefined;
  entities?: { url?: string }[] | undefined;
  replyMarkup?: { rows?: { buttons: { url?: string }[] }[] } | undefined;
};

// The same posts as the web page gives, built from the account's messages. An album arrives as
// several messages; it is one post, numbered by its first message so it is never answered twice.
export function postsFromMessages(messages: AccountMessage[], channel: string): ChannelPost[] {
  const groups = new Map<string, AccountMessage[]>();
  for (const message of [...messages].sort((a, b) => a.id - b.id)) {
    if (message.className !== "Message") continue; // "pinned a message" and the like
    const key = message.groupedId ? `g${message.groupedId.toString()}` : `m${message.id}`;
    groups.set(key, [...(groups.get(key) ?? []), message]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const text = group.map((message) => message.message ?? "").filter(Boolean).join("\n").trim();
    // Links hidden behind words or buttons, written the way extractTargets reads them.
    const links = group
      .flatMap((message) => [
        ...(message.entities ?? []).map((entity) => entity.url),
        ...(message.replyMarkup?.rows ?? []).flatMap((row) => row.buttons.map((button) => button.url)),
      ])
      .filter(Boolean)
      .map((url) => `href="${url}"`)
      .join(" ");
    return { id: first.id, text, targets: extractTargets(links, text, channel), date: first.date * 1000 };
  });
}
