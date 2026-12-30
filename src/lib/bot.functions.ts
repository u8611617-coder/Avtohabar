import { createServerFn } from "@tanstack/react-start";
import { tg } from "./telegram-api.server";

export const getBotInfo = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const me = await tg<{ username?: string; first_name?: string }>("getMe");
    return { username: me.username ?? null, name: me.first_name ?? null };
  } catch (error) {
    console.error(error);
    return { username: null, name: null };
  }
});
