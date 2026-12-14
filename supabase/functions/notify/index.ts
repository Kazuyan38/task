// 毎時 pg_cron から呼ばれる通知関数。
// - 日本時間 7〜11 時の最初の呼び出しで「今日のまとめ」を 1 日 1 回送る
// - 保留して 3 日経ったタスクを 1 回だけ知らせる
// - ?test=1 とログイン中ユーザーの JWT でテスト通知
// 何度呼ばれても重複送信しない作りなので、呼び出し自体に秘密は要らない（verify_jwt=false）。
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const pad = (n: number) => String(n).padStart(2, "0");
function jstNow() {
  const d = new Date(Date.now() + 9 * 3600e3);
  return { ymd: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, hour: d.getUTCHours() };
}
const yen = (n: number) => "¥" + n.toLocaleString("ja-JP");

type Sub = { endpoint: string; p256dh: string; auth: string; user_id: string };

async function sendTo(subs: Sub[], payload: Record<string, string>) {
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload), { TTL: 6 * 3600 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from("push_subs").delete().eq("endpoint", s.endpoint);
      else console.error("push failed", code, (e as Error).message);
    }
  }
  return sent;
}

async function getConfig(key: string) {
  const { data } = await sb.from("app_config").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}
const setConfig = (key: string, value: string) => sb.from("app_config").upsert({ key, value });

async function morning(userId: string, subs: Sub[], today: string) {
  const key = `morning:${userId}`;
  if ((await getConfig(key)) === today) return 0;
  const { data: items } = await sb.from("items").select("*").eq("user_id", userId).eq("status", "active");
  const list = items ?? [];
  const todays = list.filter((it) => (it.plan_date || it.due) === today);
  const overdue = list.filter((it) => it.due && it.due < today);
  const pays = list.filter((it) => it.kind === "expense" && it.due === today);
  const parts = [`今日の予定 ${todays.length}件`];
  if (overdue.length) parts.push(`期限切れ ${overdue.length}件`);
  if (pays.length) parts.push(`今日の支払い ${yen(pays.reduce((s, it) => s + (it.amount || 0), 0))}`);
  const first = todays.slice(0, 3).map((it) => "・" + it.title).join("\n");
  await setConfig(key, today);
  return sendTo(subs, { title: "おはようございます", body: parts.join(" / ") + (first ? "\n" + first : ""), tag: "morning" });
}

async function heldReminder(userId: string, subs: Sub[]) {
  const cutoff = new Date(Date.now() - 3 * 86400e3).toISOString();
  const { data } = await sb.from("items").select("id,title").eq("user_id", userId).eq("status", "held")
    .eq("hold_notified", false).lte("held_at", cutoff);
  if (!data?.length) return 0;
  await sb.from("items").update({ hold_notified: true, updated_at: new Date().toISOString() }).in("id", data.map((d) => d.id));
  const head = `「${data[0].title}」${data.length > 1 ? `ほか${data.length - 1}件` : ""}`;
  return sendTo(subs, { title: "保留から3日経ちました", body: `${head}をリスケするか、オススメの日に入れましょう`, tag: "held" });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const VP = Deno.env.get("VAPID_PUBLIC"), VK = Deno.env.get("VAPID_PRIVATE");
  if (!VP || !VK) return json({ error: "VAPID_PUBLIC / VAPID_PRIVATE が未設定です" }, 500);
  webpush.setVapidDetails("mailto:noreply@task.app", VP, VK);

  const { data: subsAll } = await sb.from("push_subs").select("*");
  const subs = (subsAll ?? []) as Sub[];
  const byUser = new Map<string, Sub[]>();
  subs.forEach((s) => byUser.set(s.user_id, [...(byUser.get(s.user_id) ?? []), s]));

  if (new URL(req.url).searchParams.get("test")) {
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
    const { data, error } = await sb.auth.getUser(jwt);
    if (error || !data.user) return json({ error: "ログインが必要です" }, 401);
    const mine = byUser.get(data.user.id) ?? [];
    if (!mine.length) return json({ error: "この端末の通知がまだオンになっていません" }, 400);
    return json({ sent: await sendTo(mine, { title: "task", body: "テスト通知です。毎朝7時にこの形で届きます。", tag: "test" }) });
  }

  const { ymd, hour } = jstNow();
  const result: Record<string, number> = {};
  for (const [userId, us] of byUser) {
    let n = 0;
    if (hour >= 7 && hour < 12) n += await morning(userId, us, ymd);
    n += await heldReminder(userId, us);
    result[userId] = n;
  }
  return json({ ok: true, jst: ymd, hour, result });
});
