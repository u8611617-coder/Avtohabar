import type { Tables, TablesUpdate } from "@/integrations/supabase/types";

// Where people's settings, channels and account sessions are kept. The bot code talks only to this
// interface: Lovable Cloud is the default, and the Railway process swaps in its own Postgres store.
export type BotUser = Tables<"bot_users">;
export type UserChannel = Tables<"user_channels">;
export type BotInvite = Tables<"bot_invites">;
export type BotUserChanges = Omit<TablesUpdate<"bot_users">, "chat_id" | "created_at">;
export type ChannelChanges = Pick<TablesUpdate<"user_channels">, "last_post_id" | "keyword" | "fixed_target">;

// Every method that takes a chat id touches only that person's rows.
export interface BotStore {
  ensureUser(chatId: number): Promise<void>;
  getUser(chatId: number): Promise<BotUser | null>;
  getUsers(chatIds: number[]): Promise<BotUser[]>;
  updateUser(chatId: number, changes: BotUserChanges): Promise<void>;
  allChannels(): Promise<UserChannel[]>;
  channelsOf(chatId: number): Promise<UserChannel[]>;
  countChannels(chatId: number): Promise<number>;
  hasChannel(chatId: number, username: string): Promise<boolean>;
  addChannel(chatId: number, username: string, lastPostId: number): Promise<void>;
  updateChannel(chatId: number, username: string, changes: ChannelChanges): Promise<void>;
  removeChannel(chatId: number, username: string): Promise<void>;
  loggedInUsers(): Promise<BotUser[]>;
  // An invitation to press Start on a bot; every person it is sent to gets a "pending" answer row.
  createInvite(bot: string, startParam: string | null, createdBy: number, chatIds: number[]): Promise<number>;
  getInvite(id: number): Promise<BotInvite | null>;
  // True only the first time a person who was sent the invitation answers it.
  answerInvite(id: number, chatId: number, answer: "yes" | "no"): Promise<boolean>;
}

async function admin() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin;
}

const cloudStore: BotStore = {
  async ensureUser(chatId) {
    const db = await admin();
    await db.from("bot_users").upsert({ chat_id: chatId }, { onConflict: "chat_id", ignoreDuplicates: true });
  },
  async getUser(chatId) {
    const db = await admin();
    const { data } = await db.from("bot_users").select("*").eq("chat_id", chatId).maybeSingle();
    return data;
  },
  async getUsers(chatIds) {
    const db = await admin();
    const { data } = await db.from("bot_users").select("*").in("chat_id", chatIds);
    return data ?? [];
  },
  async updateUser(chatId, changes) {
    const db = await admin();
    await db.from("bot_users").update(changes).eq("chat_id", chatId);
  },
  async allChannels() {
    const db = await admin();
    const { data } = await db.from("user_channels").select("*").order("chat_id");
    return data ?? [];
  },
  async channelsOf(chatId) {
    const db = await admin();
    const { data } = await db.from("user_channels").select("*").eq("chat_id", chatId).order("created_at");
    return data ?? [];
  },
  async countChannels(chatId) {
    const db = await admin();
    const { count } = await db.from("user_channels").select("*", { count: "exact", head: true }).eq("chat_id", chatId);
    return count ?? 0;
  },
  async hasChannel(chatId, username) {
    const db = await admin();
    const { data } = await db
      .from("user_channels")
      .select("username")
      .eq("chat_id", chatId)
      .eq("username", username)
      .maybeSingle();
    return Boolean(data);
  },
  async addChannel(chatId, username, lastPostId) {
    const db = await admin();
    await db.from("user_channels").upsert({ chat_id: chatId, username, last_post_id: lastPostId });
  },
  async updateChannel(chatId, username, changes) {
    const db = await admin();
    await db.from("user_channels").update(changes).eq("chat_id", chatId).eq("username", username);
  },
  async removeChannel(chatId, username) {
    const db = await admin();
    await db.from("user_channels").delete().eq("chat_id", chatId).eq("username", username);
  },
  async loggedInUsers() {
    const db = await admin();
    const { data } = await db.from("bot_users").select("*").eq("logged_in", true).not("session", "is", null);
    return data ?? [];
  },
  async createInvite(bot, startParam, createdBy, chatIds) {
    const db = await admin();
    const { data, error } = await db
      .from("bot_invites")
      .insert({ bot_username: bot, start_param: startParam, created_by: createdBy })
      .select("id")
      .single();
    if (error || !data) throw new Error("Could not create the invitation");
    if (chatIds.length)
      await db.from("bot_invite_answers").insert(chatIds.map((chat_id) => ({ invite_id: data.id, chat_id, answer: "pending" })));
    return data.id;
  },
  async getInvite(id) {
    const db = await admin();
    const { data } = await db.from("bot_invites").select("*").eq("id", id).maybeSingle();
    return data;
  },
  async answerInvite(id, chatId, answer) {
    const db = await admin();
    const { data } = await db
      .from("bot_invite_answers")
      .update({ answer, answered_at: new Date().toISOString() })
      .eq("invite_id", id)
      .eq("chat_id", chatId)
      .eq("answer", "pending")
      .select("invite_id");
    return (data?.length ?? 0) > 0;
  },
};

let active: BotStore = cloudStore;

export function botStore(): BotStore {
  return active;
}

// Called once at startup by the Railway process, before any update is handled.
export function setBotStore(store: BotStore): void {
  active = store;
}
