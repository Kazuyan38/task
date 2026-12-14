-- ToDo の手動並べ替え（長押しドラッグ）の順番。null は「期限順で差し込む」
alter table public.items add column if not exists sort_order double precision;
