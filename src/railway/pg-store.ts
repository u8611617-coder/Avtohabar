import postgres from "postgres";
import type { BotInvite, BotStore, BotUser, UserChannel } from "../lib/bot-store.server";

type Value = string | number | boolean | null;

// The same tables as on Lovable Cloud, kept in the Postgres database of the Railway project.
export async function createPgStore(url: string): Promise<BotStore & { close(): Promise<void> }> {
  const sql = postgres(url, {
    max: 5,
    ssl: "prefer", // encrypted when the database offers it, plain inside a private network
    onnotice: () => undefined,
    // Chat ids and post ids are bigint; they fit a JS number and the bot code compares them as numbers.
    types: {
      bigint: { to: 20, from: [20], serialize: (value: number) => String(value), parse: (value: string) => Number(value) },
    },
  });

  await sql`
    create table if not exists bot_users (
      chat_id bigint primary key,
      message_text text not null default 'Assalomu alaykum! Kanaldagi e''loningiz bo''yicha yozyapman.',
      session text,
      phone text,
      phone_code_hash text,
      login_token text,
      login_token_expires_at timestamptz,
      pending_action text,
      logged_in boolean not null default false,
      auto_send boolean not null default true,
      ai_enabled boolean not null default false,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )`;
  await sql`
    create table if not exists user_channels (
      chat_id bigint not null references bot_users(chat_id) on delete cascade,
      username text not null,
      last_post_id bigint not null default 0,
      keyword text,
      fixed_target text,
      created_at timestamptz not null default now(),
      primary key (chat_id, username)
    )`;

  await sql`
    create table if not exists bot_invites (
      id bigint generated always as identity primary key,
      bot_username text not null,
      start_param text,
      created_by bigint not null,
      created_at timestamptz not null default now()
    )`;
  await sql`
    create table if not exists bot_invite_answers (
      invite_id bigint not null references bot_invites(id) on delete cascade,
      chat_id bigint not null,
      answer text not null,
      answered_at timestamptz not null default now(),
      primary key (invite_id, chat_id)
    )`;

  // Timestamps come back as Date objects here; the bot code never reads them.
  const users = (rows: unknown) => rows as BotUser[];
  const channels = (rows: unknown) => rows as UserChannel[];

  return {
    async ensureUser(chatId) {
      await sql`insert into bot_users (chat_id) values (${chatId}) on conflict (chat_id) do nothing`;
    },
    async getUser(chatId) {
      return users(await sql`select * from bot_users where chat_id = ${chatId}`)[0] ?? null;
    },
    async getUsers(chatIds) {
      if (!chatIds.length) return [];
      return users(await sql`select * from bot_users where chat_id in ${sql(chatIds)}`);
    },
    async updateUser(chatId, changes) {
      const values = changes as Record<string, Value>;
      if (!Object.keys(values).length) return;
      await sql`update bot_users set ${sql(values)} where chat_id = ${chatId}`;
    },
    async allChannels() {
      return channels(await sql`select * from user_channels order by chat_id`);
    },
    async channelsOf(chatId) {
      return channels(await sql`select * from user_channels where chat_id = ${chatId} order by created_at`);
    },
    async countChannels(chatId) {
      const [row] = await sql`select count(*)::int as count from user_channels where chat_id = ${chatId}`;
      return Number(row?.["count"] ?? 0);
    },
    async hasChannel(chatId, username) {
      const rows = await sql`select 1 from user_channels where chat_id = ${chatId} and username = ${username}`;
      return rows.length > 0;
    },
    async addChannel(chatId, username, lastPostId) {
      await sql`
        insert into user_channels (chat_id, username, last_post_id) values (${chatId}, ${username}, ${lastPostId})
        on conflict (chat_id, username) do update set last_post_id = excluded.last_post_id`;
    },
    async updateChannel(chatId, username, changes) {
      const values = changes as Record<string, Value>;
      if (!Object.keys(values).length) return;
      await sql`update user_channels set ${sql(values)} where chat_id = ${chatId} and username = ${username}`;
    },
    async removeChannel(chatId, username) {
      await sql`delete from user_channels where chat_id = ${chatId} and username = ${username}`;
    },
    async loggedInUsers() {
      return users(await sql`select * from bot_users where logged_in and session is not null`);
    },
    async createInvite(bot, startParam, createdBy, chatIds) {
      const [row] = await sql`
        insert into bot_invites (bot_username, start_param, created_by) values (${bot}, ${startParam}, ${createdBy})
        returning id`;
      const id = Number(row?.["id"]);
      for (const chatId of chatIds)
        await sql`insert into bot_invite_answers (invite_id, chat_id, answer) values (${id}, ${chatId}, 'pending')`;
      return id;
    },
    async getInvite(id) {
      return ((await sql`select * from bot_invites where id = ${id}`)[0] as unknown as BotInvite | undefined) ?? null;
    },
    async answerInvite(id, chatId, answer) {
      const rows = await sql`
        update bot_invite_answers set answer = ${answer}, answered_at = now()
        where invite_id = ${id} and chat_id = ${chatId} and answer = 'pending' returning invite_id`;
      return rows.length > 0;
    },
    close: () => sql.end({ timeout: 5 }),
  };
}
