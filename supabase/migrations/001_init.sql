-- task: 単一ユーザー用のタスク・支出データ
-- items は todo タスクと支出期限を 1 表で持つ（kind で区別）。
-- 完全削除も行を消さず status='purged' の墓標にする（オフライン端末との差分同期で消えたことを伝えるため）。

create table public.items (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null default 'task' check (kind in ('task','expense')),
  title text not null default '',
  content text not null default '',
  due date,                       -- 期限
  plan_date date,                 -- 取り組む日（任意）
  plan_time text,                 -- 取り組む時刻 'HH:MM'（任意）
  auto_placed boolean not null default false,
  status text not null default 'active'
    check (status in ('active','held','deleted','done','paid','purged')),
  held_at timestamptz,
  hold_notified boolean not null default false,
  focus_sec integer not null default 0,
  amount integer,                 -- 支出額（円）
  recur text not null default 'none' check (recur in ('none','monthly','yearly','days')),
  recur_days integer,
  next_id uuid,                   -- 支払い時に自動生成した次回分（元に戻す用）
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index items_user_updated on public.items(user_id, updated_at);
create index items_held on public.items(status, held_at) where status = 'held';

create table public.push_subs (
  endpoint text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

-- サーバー側だけが読む設定（VAPID 鍵・MCP トークン等）。ポリシー無し＝service_role 以外は読めない。
create table public.app_config (
  key text primary key,
  value text not null
);

alter table public.items enable row level security;
alter table public.push_subs enable row level security;
alter table public.app_config enable row level security;

create policy items_owner on public.items for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy subs_owner on public.push_subs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
