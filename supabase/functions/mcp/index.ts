// task の MCP サーバー（Streamable HTTP・JSON 応答のみ）。
// 常駐型 AI エージェントから ToDo・保留・支出期限を読み書きする。
// 認証: Authorization: Bearer <MCP_TOKEN> か、URL の ?key=<MCP_TOKEN>（ヘッダーを付けられないクライアント用）。
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-session-id, mcp-protocol-version",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// ===== 日付（日本時間）=====
const pad = (n: number) => String(n).padStart(2, "0");
const fmt = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const todayJst = () => fmt(new Date(Date.now() + 9 * 3600e3));
const parse = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const addDays = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); };
function addMonths(s: string, n: number) {
  const d = parse(s), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fmt(d);
}
const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

// ===== データ =====
type Item = Record<string, any>;
let ownerId: string | null = null;
async function owner() {
  if (ownerId) return ownerId;
  const want = Deno.env.get("OWNER_EMAIL");
  const { data, error } = await sb.auth.admin.listUsers({ perPage: 50 });
  if (error) throw error;
  const users = data.users.sort((a, b) => a.created_at.localeCompare(b.created_at));
  const u = want ? users.find((x) => x.email === want) : users[0];
  if (!u) throw new Error("ログイン用ユーザーがまだ作られていません");
  return (ownerId = u.id);
}
async function loadAll(): Promise<Item[]> {
  const { data, error } = await sb.from("items").select("*").eq("user_id", await owner()).neq("status", "purged");
  if (error) throw error;
  return data ?? [];
}
async function getItem(id: string): Promise<Item> {
  const { data, error } = await sb.from("items").select("*").eq("user_id", await owner()).eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error(`id ${id} の項目がありません`);
  return data;
}
async function put(it: Item) {
  const row = { ...it, user_id: await owner(), updated_at: new Date().toISOString() };
  delete row.synced_at;
  const { data, error } = await sb.from("items").upsert(row).select().single();
  if (error) throw error;
  return data;
}
const dayOf = (it: Item) => it.plan_date || it.due || null;
const sortKey = (it: Item) => (it.due || it.plan_date || "9999-12-31") + " " + (it.plan_time || "99:99");
const byDue = (a: Item, b: Item) => {
  const ka = sortKey(a), kb = sortKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : (a.created_at || "").localeCompare(b.created_at || "");
};
// アプリの ToDo と同じ並び（logic.js の orderTodo と同じ規則）: 長押しで並べ替えたもの（sort_order あり）は
// その順を保ち、並べ替えていないものは期限順で間に差し込む
function orderTodo(list: Item[]) {
  const manual = list.filter((it) => it.sort_order != null).sort((a, b) => a.sort_order - b.sort_order);
  const auto = list.filter((it) => it.sort_order == null).sort(byDue);
  const out: Item[] = [];
  let i = 0, j = 0;
  while (i < manual.length || j < auto.length) {
    if (j >= auto.length || (i < manual.length && byDue(auto[j], manual[i]) >= 0)) out.push(manual[i++]);
    else out.push(auto[j++]);
  }
  return out;
}
function suggestDay(items: Item[], today: string) {
  const c: Record<string, number> = {};
  items.filter((it) => it.status === "active").forEach((it) => { const d = dayOf(it); if (d) c[d] = (c[d] || 0) + 1; });
  let best = addDays(today, 1);
  for (let i = 2; i <= 3; i++) { const d = addDays(today, i); if ((c[d] || 0) < (c[best] || 0)) best = d; }
  return best;
}
function nextDue(it: Item) {
  if (!it.due) return null;
  if (it.recur === "monthly") return addMonths(it.due, 1);
  if (it.recur === "yearly") return addMonths(it.due, 12);
  if (it.recur === "days" && it.recur_days > 0) return addDays(it.due, it.recur_days);
  return null;
}
const brief = (it: Item) => {
  const o: Item = { id: it.id, kind: it.kind, title: it.title, status: it.status };
  for (const k of ["content", "due", "plan_date", "plan_time", "amount", "recur", "recur_days", "held_at", "completed_at"]) if (it[k]) o[k] = it[k];
  if (it.focus_sec) o.focus_min = Math.round(it.focus_sec / 60);
  return o;
};
function blank(kind: string): Item {
  return { id: crypto.randomUUID(), kind, title: "", content: "", due: null, plan_date: null, plan_time: null, auto_placed: false,
    status: "active", held_at: null, hold_notified: false, focus_sec: 0, amount: null, recur: "none", recur_days: null,
    next_id: null, completed_at: null, created_at: new Date().toISOString() };
}

// ===== ツール =====
const S = (props: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties: props, required });
const str = (description: string) => ({ type: "string", description });
const date = (description: string) => ({ type: "string", description: description + "（YYYY-MM-DD）" });
const ID = { id: str("項目の id（list_items で得る）") };

const TOOLS: { name: string; description: string; inputSchema: unknown; run: (a: any) => Promise<unknown> }[] = [
  {
    name: "get_overview",
    description: "今日の状況のまとめ: 今日の予定、期限切れ、保留中、今月の支出合計。最初に呼ぶとよい。",
    inputSchema: S({}),
    run: async () => {
      const all = await loadAll(), t = todayJst(), ym = t.slice(0, 7);
      const active = all.filter((it) => it.status === "active");
      const month = all.filter((it) => it.kind === "expense" && it.due?.startsWith(ym) && ["active", "paid", "held"].includes(it.status));
      return {
        today: t,
        today_items: orderTodo(active.filter((it) => dayOf(it) === t)).map(brief),
        overdue: active.filter((it) => it.due && it.due < t).sort(byDue).map(brief),
        held: all.filter((it) => it.status === "held").map(brief),
        month_expense_total: month.reduce((s, it) => s + (it.amount || 0), 0),
        month_expense_unpaid: month.filter((it) => it.status !== "paid").reduce((s, it) => s + (it.amount || 0), 0),
      };
    },
  },
  {
    name: "list_items",
    description: "一覧を返す。view: todo（未完了。アプリの ToDo と同じ並び＝手動で並べ替えた順、それ以外は期限順で差し込む）/ held（保留中）/ deleted（削除済み）/ done（完了履歴）/ expenses（month の支出）/ day（date の予定）",
    inputSchema: S({ view: { type: "string", enum: ["todo", "held", "deleted", "done", "expenses", "day"] },
      date: date("view=day のときの日付"), month: str("view=expenses のときの月 YYYY-MM。省略時は今月") }, ["view"]),
    run: async ({ view, date: d, month }) => {
      const all = await loadAll();
      if (view === "todo") return orderTodo(all.filter((it) => it.status === "active")).map(brief);
      if (view === "held" || view === "deleted") return all.filter((it) => it.status === view).sort(byDue).map(brief);
      if (view === "done") return all.filter((it) => ["done", "paid"].includes(it.status))
        .sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || "")).slice(0, 50).map(brief);
      if (view === "day") { if (!isDate(d)) throw new Error("date が必要です"); return orderTodo(all.filter((it) => it.status === "active" && dayOf(it) === d)).map(brief); }
      const ym = month || todayJst().slice(0, 7);
      const l = all.filter((it) => it.kind === "expense" && it.due?.startsWith(ym) && ["active", "paid", "held"].includes(it.status)).sort(byDue);
      return { month: ym, total: l.reduce((s, it) => s + (it.amount || 0), 0), items: l.map(brief) };
    },
  },
  {
    name: "add_task",
    description: "タスクを追加。期限（due）も取り組む日（plan_date）も無いときは、明日から3日間で予定が最少の日に自動で入れる。",
    inputSchema: S({ title: str("タスク名"), content: str("内容・メモ"), due: date("期限"), plan_date: date("取り組む日"), plan_time: str("取り組む時刻 HH:MM") }, ["title"]),
    run: async (a) => {
      const it = blank("task");
      it.title = a.title; it.content = a.content || "";
      it.due = isDate(a.due) ? a.due : null; it.plan_date = isDate(a.plan_date) ? a.plan_date : null;
      it.plan_time = a.plan_time || null;
      if (!it.due && !it.plan_date) { it.plan_date = suggestDay(await loadAll(), todayJst()); it.auto_placed = true; }
      return brief(await put(it));
    },
  },
  {
    name: "update_item",
    description: "タスク・支出の内容を変更する（指定した項目だけ変わる）。日付を消すときは空文字を渡す。",
    inputSchema: S({ ...ID, title: str(""), content: str(""), due: date("期限"), plan_date: date("取り組む日"), plan_time: str("HH:MM"),
      amount: { type: "integer" }, recur: { type: "string", enum: ["none", "monthly", "yearly", "days"] }, recur_days: { type: "integer" } }, ["id"]),
    run: async (a) => {
      const it = await getItem(a.id);
      for (const k of ["title", "content", "plan_time", "amount", "recur", "recur_days"]) if (a[k] !== undefined) it[k] = a[k];
      for (const k of ["due", "plan_date"]) if (a[k] !== undefined) it[k] = a[k] === "" ? null : (isDate(a[k]) ? a[k] : it[k]);
      if (a.plan_date !== undefined) it.auto_placed = false;
      if (a.due !== undefined || a.plan_date !== undefined) it.sort_order = null;   // 日付を変えたら期限順の位置に入り直す（アプリと同じ）
      return brief(await put(it));
    },
  },
  {
    name: "complete_task",
    description: "タスクを完了にする（完了履歴へ移る）。focus_min で取り組んだ分数を足せる。",
    inputSchema: S({ ...ID, focus_min: { type: "integer" } }, ["id"]),
    run: async (a) => {
      const it = await getItem(a.id);
      it.status = "done"; it.completed_at = new Date().toISOString();
      if (a.focus_min) it.focus_sec = (it.focus_sec || 0) + a.focus_min * 60;
      return brief(await put(it));
    },
  },
  {
    name: "hold_task",
    description: "タスクを保留中に移す（3日経つと通知される）。",
    inputSchema: S(ID, ["id"]),
    run: async (a) => brief(await put({ ...(await getItem(a.id)), status: "held", held_at: new Date().toISOString(), hold_notified: false })),
  },
  {
    name: "reschedule",
    description: "保留中・期限切れのタスクに新しい期限を設定し ToDo に戻す。due を省略するとオススメ（明日から3日で予定が最少の日）に入れる。",
    inputSchema: S({ ...ID, due: date("新しい期限") }, ["id"]),
    run: async (a) => {
      const it = await getItem(a.id);
      it.status = "active"; it.held_at = null; it.sort_order = null;
      if (isDate(a.due)) it.due = a.due;
      else { it.plan_date = suggestDay((await loadAll()).filter((x) => x.id !== it.id), todayJst()); it.auto_placed = true; }
      return brief(await put(it));
    },
  },
  {
    name: "delete_item",
    description: "削除済みに移す（アプリから復元できる）。",
    inputSchema: S(ID, ["id"]),
    run: async (a) => brief(await put({ ...(await getItem(a.id)), status: "deleted" })),
  },
  {
    name: "restore_item",
    description: "削除済み・保留中・完了の項目を未完了に戻す。",
    inputSchema: S(ID, ["id"]),
    run: async (a) => brief(await put({ ...(await getItem(a.id)), status: "active", held_at: null, completed_at: null })),
  },
  {
    name: "add_expense",
    description: "支出期限を追加（ToDo に ¥ ボタン付きで並ぶ）。recur: none（不定期）/ monthly / yearly / days（recur_days 日ごと）。",
    inputSchema: S({ title: str("名前（例: 家賃）"), amount: { type: "integer", description: "金額（円）" }, due: date("支払期限"),
      content: str("内容"), recur: { type: "string", enum: ["none", "monthly", "yearly", "days"] }, recur_days: { type: "integer" } }, ["title", "amount", "due"]),
    run: async (a) => {
      if (!isDate(a.due)) throw new Error("due は YYYY-MM-DD で指定してください");
      const it = blank("expense");
      Object.assign(it, { title: a.title, amount: a.amount, due: a.due, content: a.content || "", recur: a.recur || "none",
        recur_days: a.recur === "days" ? (a.recur_days || 30) : null });
      return brief(await put(it));
    },
  },
  {
    name: "pay_expense",
    description: "支出を支払い済みにする。定期支出なら次回分を自動で作る。",
    inputSchema: S(ID, ["id"]),
    run: async (a) => {
      const it = await getItem(a.id);
      if (it.kind !== "expense") throw new Error("支出ではありません");
      const nd = nextDue(it);
      let next = null;
      if (nd) {
        const n = blank("expense");
        Object.assign(n, { title: it.title, content: it.content, amount: it.amount, due: nd, recur: it.recur, recur_days: it.recur_days });
        next = await put(n);
        it.next_id = next.id;
      }
      it.status = "paid"; it.completed_at = new Date().toISOString();
      return { paid: brief(await put(it)), next: next && brief(next) };
    },
  },
  {
    name: "move_task",
    description: "ToDo の並び順を変える（アプリで長押しして並べ替えるのと同じ）。id のタスクを、position（1 始まりの順位）か、" +
      "before_id の直前・after_id の直後のどれか 1 つで指定した位置へ動かす。並べ替えた後は ToDo 全件の手動順として保存される。" +
      "期限や取り組む日を後で変えると、そのタスクは期限順の位置に戻る。",
    inputSchema: S({ ...ID, position: { type: "integer", description: "移動先の順位（1 が一番上）" },
      before_id: str("この id のタスクの直前へ"), after_id: str("この id のタスクの直後へ") }, ["id"]),
    run: async (a) => {
      const modes = ["position", "before_id", "after_id"].filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== "");
      if (modes.length !== 1) throw new Error("position・before_id・after_id のどれか 1 つだけを指定してください");
      const list = orderTodo((await loadAll()).filter((it) => it.status === "active"));
      const from = list.findIndex((it) => it.id === a.id);
      if (from < 0) throw new Error(`id ${a.id} は ToDo（未完了）にありません`);
      const [moving] = list.splice(from, 1);
      let to: number;
      if (modes[0] === "position") {
        if (!Number.isInteger(a.position) || a.position < 1) throw new Error("position は 1 以上の整数で指定してください");
        to = Math.min(a.position - 1, list.length);
      } else {
        const ref = modes[0] === "before_id" ? a.before_id : a.after_id;
        if (ref === a.id) throw new Error("自分自身は基準にできません");
        const k = list.findIndex((it) => it.id === ref);
        if (k < 0) throw new Error(`id ${ref} は ToDo（未完了）にありません`);
        to = modes[0] === "before_id" ? k : k + 1;
      }
      list.splice(to, 0, moving);
      // アプリの saveOrder と同じく、ToDo 全件に 1 からの順番を振り直し、変わったものだけ保存する
      const now = new Date().toISOString(), uid = await owner();
      const changed = list.map((it, i) => ({ it, n: i + 1 })).filter(({ it, n }) => it.sort_order !== n)
        .map(({ it, n }) => { const row = { ...it, sort_order: n, user_id: uid, updated_at: now }; delete row.synced_at; return row; });
      if (changed.length) { const { error } = await sb.from("items").upsert(changed); if (error) throw error; }
      return { moved: brief(moving), position: to + 1, todo: list.map((it) => ({ id: it.id, title: it.title })) };
    },
  },
  {
    name: "suggest_day",
    description: "明日から3日間で予定が一番少ない日を返す。",
    inputSchema: S({}),
    run: async () => ({ date: suggestDay(await loadAll(), todayJst()) }),
  },
];

const INSTRUCTIONS = "task はユーザー本人の ToDo・スケジュール・支出期限アプリ。日付は日本時間の YYYY-MM-DD。" +
  "まず get_overview で状況を把握し、id は list_items から取ること。削除は delete_item（復元可能）を使う。";

async function handle(msg: any) {
  const { id, method, params } = msg;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "initialize") {
    return ok({ protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: "task", version: "1.0.0" }, instructions: INSTRUCTIONS });
  }
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (method === "tools/call") {
    const t = TOOLS.find((x) => x.name === params?.name);
    if (!t) return err(-32602, `unknown tool: ${params?.name}`);
    try {
      const out = await t.run(params?.arguments ?? {});
      return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 1) }] });
    } catch (e) {
      return ok({ content: [{ type: "text", text: "エラー: " + (e as Error).message }], isError: true });
    }
  }
  return err(-32601, `method not found: ${method}`);
}

function authorized(req: Request) {
  const want = Deno.env.get("MCP_TOKEN");
  if (!want) return false;
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "") || new URL(req.url).searchParams.get("key") || "";
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (!authorized(req)) return json({ error: "unauthorized" }, 401);
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { ...CORS, Allow: "POST" } });
  let body: any;
  try { body = await req.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400); }
  const msgs = Array.isArray(body) ? body : [body];
  const out = [];
  for (const m of msgs) if (m && m.id !== undefined && m.id !== null) out.push(await handle(m));
  if (!out.length) return new Response(null, { status: 202, headers: CORS });
  return json(Array.isArray(body) ? out : out[0]);
});
