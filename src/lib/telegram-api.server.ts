const GATEWAY_URL = "https://connector-gateway.lovable.dev/telegram";

// Calls the bot (not the personal account). With TELEGRAM_BOT_TOKEN set (the Railway process) it
// talks to Telegram directly; otherwise it goes through the connector gateway.
export async function tg<T = unknown>(method: string, body: Record<string, unknown> = {}): Promise<T> {
  const botToken = process.env["TELEGRAM_BOT_TOKEN"];
  let url = `${GATEWAY_URL}/${method}`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (botToken) {
    url = `https://api.telegram.org/bot${botToken}/${method}`;
  } else {
    const lovableKey = process.env["LOVABLE_API_KEY"];
    const telegramKey = process.env["TELEGRAM_API_KEY"];
    if (!lovableKey) throw new Error("LOVABLE_API_KEY is not configured");
    if (!telegramKey) throw new Error("TELEGRAM_API_KEY is not configured");
    headers["Authorization"] = `Bearer ${lovableKey}`;
    headers["X-Connection-Api-Key"] = telegramKey;
  }

  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  if (!response.ok) {
    const errorBody = await response.text();
    console.error(`Telegram ${method} failed [${response.status}]: ${errorBody}`);
    throw new Error(`Telegram ${method} failed [${response.status}]: ${errorBody}`);
  }
  const json = (await response.json()) as { ok: boolean; result: T; description?: string };
  if (!json.ok) throw new Error(`Telegram ${method} failed: ${json.description ?? "unknown"}`);
  return json.result;
}
