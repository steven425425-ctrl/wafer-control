-- =====================================================================
-- Wafer Control 共用資料庫結構（Supabase / PostgreSQL）
-- 使用方式：Supabase 後台 → SQL Editor → 貼上整份 → Run（可重複執行，不會重複建立資料）
--
-- 權限設計：
--   * 所有人（anon）只能「讀取」資料表。
--   * 前台只能透過 set_selection() 修改「狀態／使用機台／使用者／備註」。
--   * LOT ID、更新時間、下拉選項、規則、新增刪除列：必須透過 admin_* 函式，
--     並由資料庫驗證管理員密碼（密碼以 bcrypt 雜湊存在資料庫，不在網頁程式碼裡）。
--   * 預設管理員密碼為 admin123，請登入後台後立刻修改。
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;

-- ---------- 資料表 ----------
create table if not exists public.wafer_rows (
  id            text primary key,
  sort_order    int  not null default 0,
  name          text not null,
  pcs           int  not null default 0,
  updated_at    text not null default '',
  custom_lot_id text not null default '',
  status        text not null default '',
  tool          text not null default '',
  user_name     text not null default '',
  note          text not null default ''
);

create table if not exists public.wafer_config (
  id        int primary key default 1 check (id = 1),
  options   jsonb not null default '{"statuses":[],"tools":[],"users":[]}'::jsonb,
  lot_rules jsonb not null default '{}'::jsonb
);

create table if not exists public.wafer_admin (
  id      int primary key default 1 check (id = 1),
  pw_hash text not null
);

alter table public.wafer_rows   enable row level security;
alter table public.wafer_config enable row level security;
alter table public.wafer_admin  enable row level security;

-- 只開放讀取；wafer_admin 完全不開放（沒有任何 policy、沒有任何 grant）
drop policy if exists "wafer_rows_read"   on public.wafer_rows;
drop policy if exists "wafer_config_read" on public.wafer_config;
create policy "wafer_rows_read"   on public.wafer_rows   for select to anon, authenticated using (true);
create policy "wafer_config_read" on public.wafer_config for select to anon, authenticated using (true);

revoke all on public.wafer_rows, public.wafer_config, public.wafer_admin from anon, authenticated;
grant select on public.wafer_rows, public.wafer_config to anon, authenticated;

-- ---------- 初始資料 ----------
insert into public.wafer_config (id) values (1) on conflict (id) do nothing;

insert into public.wafer_admin (id, pw_hash)
values (1, extensions.crypt('admin123', extensions.gen_salt('bf')))
on conflict (id) do nothing;

with groups(name, pcs, cnt, grp) as (
  values ('Dummy run wafer', 25, 5, 1),
         ('WTCC wafer',      25, 8, 2),
         ('PM wafer',        25, 6, 3),
         ('FOCAL wafer',     13, 4, 4),
         ('MMO wafer',       13, 4, 5)
), expanded as (
  select g.name, g.pcs, g.grp, generate_series(1, g.cnt) as i from groups g
)
insert into public.wafer_rows (id, sort_order, name, pcs, updated_at)
select 'row-' || (row_number() over (order by grp, i)),
       (row_number() over (order by grp, i))::int,
       name, pcs, '2026/12/26'
from expanded
where not exists (select 1 from public.wafer_rows);

-- ---------- 內部：驗證管理員密碼 ----------
create or replace function private.admin_ok(p_password text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  ok boolean;
begin
  select exists (
    select 1 from public.wafer_admin a
    where a.pw_hash = extensions.crypt(coalesce(p_password, ''), a.pw_hash)
  ) into ok;
  if not ok then
    perform pg_sleep(0.5); -- 稍微拖慢錯誤嘗試
  end if;
  return ok;
end;
$$;
revoke all on function private.admin_ok(text) from public, anon, authenticated;

-- ---------- 公開：讀取全部資料 ----------
create or replace function public.get_state()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'options',  c.options,
    'lotRules', c.lot_rules,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'name', r.name, 'pcs', r.pcs, 'updatedAt', r.updated_at,
        'customLotId', r.custom_lot_id, 'status', r.status, 'tool', r.tool,
        'user', r.user_name, 'note', r.note
      ) order by r.sort_order, r.id)
      from public.wafer_rows r
    ), '[]'::jsonb)
  )
  from public.wafer_config c
  where c.id = 1;
$$;

-- ---------- 公開：前台修改狀態／機台／使用者／備註 ----------
create or replace function public.set_selection(p_row_id text, p_field text, p_value text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_val  text := coalesce(p_value, '');
  v_opts jsonb;
begin
  if p_field not in ('status', 'tool', 'user', 'note') then
    raise exception 'invalid field' using errcode = '22023';
  end if;
  if length(v_val) > 500 then
    raise exception 'value too long' using errcode = '22001';
  end if;

  if p_field <> 'note' and v_val <> '' then
    select options into v_opts from public.wafer_config where id = 1;
    if not ((v_opts -> (case p_field when 'status' then 'statuses'
                                      when 'tool'   then 'tools'
                                      else 'users' end)) ? v_val) then
      raise exception 'unknown option' using errcode = '22023';
    end if;
  end if;

  update public.wafer_rows
  set status    = case when p_field = 'status' then v_val else status    end,
      tool      = case when p_field = 'tool'   then v_val else tool      end,
      user_name = case when p_field = 'user'   then v_val else user_name end,
      note      = case when p_field = 'note'   then v_val else note      end
  where id = p_row_id;
end;
$$;

-- ---------- 管理員：驗證密碼 ----------
create or replace function public.admin_check(p_password text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  return private.admin_ok(p_password);
end;
$$;

-- ---------- 管理員：修改密碼 ----------
create or replace function public.admin_change_password(p_old text, p_new text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.admin_ok(p_old) then
    return false;
  end if;
  if length(coalesce(p_new, '')) < 4 then
    raise exception 'password too short' using errcode = '22023';
  end if;
  update public.wafer_admin
  set pw_hash = extensions.crypt(p_new, extensions.gen_salt('bf'))
  where id = 1;
  return true;
end;
$$;

-- ---------- 管理員：儲存整份設定與資料列 ----------
-- p_apply_selections = false：保留資料庫目前的 狀態/機台/使用者/備註（避免蓋掉別人剛填的）
-- p_apply_selections = true ：連同 狀態/機台/使用者/備註 一起以傳入內容覆蓋（重置、匯入、改名/刪除選項時使用）
create or replace function public.admin_save_config(
  p_password          text,
  p_options           jsonb,
  p_lot_rules         jsonb,
  p_rows              jsonb,
  p_apply_selections  boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.admin_ok(p_password) then
    raise exception 'invalid admin password' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_array_length(p_rows) not between 1 and 500 then
    raise exception 'invalid rows' using errcode = '22023';
  end if;
  if jsonb_typeof(p_options) is distinct from 'object'
     or jsonb_typeof(p_lot_rules) is distinct from 'object' then
    raise exception 'invalid config' using errcode = '22023';
  end if;

  update public.wafer_config
  set options = jsonb_build_object(
        'statuses', coalesce(p_options -> 'statuses', '[]'::jsonb),
        'tools',    coalesce(p_options -> 'tools',    '[]'::jsonb),
        'users',    coalesce(p_options -> 'users',    '[]'::jsonb)),
      lot_rules = p_lot_rules
  where id = 1;

  delete from public.wafer_rows
  where id not in (select r ->> 'id' from jsonb_array_elements(p_rows) r);

  insert into public.wafer_rows as w
    (id, sort_order, name, pcs, updated_at, custom_lot_id, status, tool, user_name, note)
  select
    r ->> 'id',
    t.ord::int,
    left(coalesce(r ->> 'name', ''), 100),
    greatest(0, floor(coalesce(nullif(r ->> 'pcs', '')::numeric, 0)))::int,
    left(coalesce(r ->> 'updatedAt', ''), 30),
    left(coalesce(r ->> 'customLotId', ''), 100),
    case when p_apply_selections then left(coalesce(r ->> 'status', ''), 100) else '' end,
    case when p_apply_selections then left(coalesce(r ->> 'tool', ''), 100)   else '' end,
    case when p_apply_selections then left(coalesce(r ->> 'user', ''), 100)   else '' end,
    case when p_apply_selections then left(coalesce(r ->> 'note', ''), 500)   else '' end
  from jsonb_array_elements(p_rows) with ordinality as t(r, ord)
  on conflict (id) do update set
    sort_order    = excluded.sort_order,
    name          = excluded.name,
    pcs           = excluded.pcs,
    updated_at    = excluded.updated_at,
    custom_lot_id = excluded.custom_lot_id,
    status    = case when p_apply_selections then excluded.status    else w.status    end,
    tool      = case when p_apply_selections then excluded.tool      else w.tool      end,
    user_name = case when p_apply_selections then excluded.user_name else w.user_name end,
    note      = case when p_apply_selections then excluded.note      else w.note      end;

  -- 清掉已不存在於選項清單的殘留選取
  update public.wafer_rows set status = ''
  where status <> '' and not ((select options -> 'statuses' from public.wafer_config where id = 1) ? status);
  update public.wafer_rows set tool = ''
  where tool <> '' and not ((select options -> 'tools' from public.wafer_config where id = 1) ? tool);
  update public.wafer_rows set user_name = ''
  where user_name <> '' and not ((select options -> 'users' from public.wafer_config where id = 1) ? user_name);
end;
$$;

-- ---------- 函式權限：只開放必要的 5 個 ----------
revoke all on function public.get_state()                                     from public, anon, authenticated;
revoke all on function public.set_selection(text, text, text)                 from public, anon, authenticated;
revoke all on function public.admin_check(text)                               from public, anon, authenticated;
revoke all on function public.admin_change_password(text, text)               from public, anon, authenticated;
revoke all on function public.admin_save_config(text, jsonb, jsonb, jsonb, boolean) from public, anon, authenticated;

grant execute on function public.get_state()                                     to anon, authenticated;
grant execute on function public.set_selection(text, text, text)                 to anon, authenticated;
grant execute on function public.admin_check(text)                               to anon, authenticated;
grant execute on function public.admin_change_password(text, text)               to anon, authenticated;
grant execute on function public.admin_save_config(text, jsonb, jsonb, jsonb, boolean) to anon, authenticated;
