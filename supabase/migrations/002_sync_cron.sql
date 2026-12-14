-- 差分同期は端末の時計ではなくサーバー時刻 synced_at で取る（端末の時計ずれで取りこぼさないため）
alter table public.items add column synced_at timestamptz not null default now();
create index items_user_synced on public.items(user_id, synced_at);

create or replace function public.touch_synced_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.synced_at := now();
  return new;
end $$;

create trigger items_synced before insert or update on public.items
  for each row execute function public.touch_synced_at();

-- 毎時 notify 関数を呼ぶ（7時のまとめ通知・保留3日通知。関数側で重複送信を防ぐ）
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('task-notify-hourly', '0 * * * *', $$
  select net.http_post(
    url := 'https://ltnjzeirssmjtxoyusqt.supabase.co/functions/v1/notify',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb)
$$);
