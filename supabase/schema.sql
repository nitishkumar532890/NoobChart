-- NoobChart Supabase Cloud Schema (Project: noobchart / wpoqajgxanexuqryeoxa)
-- Run once in Supabase Dashboard -> SQL Editor

create table if not exists public.nc_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Trader',
  handle text not null default 'noobchart_user',
  market_focus text not null default 'XAUUSD · Crypto · Forex',
  bio text not null default 'Pure price-action chart analysis workspace.',
  avatar_url text,
  telegram_chat_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.nc_chart_drawings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  drawings jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  unique (user_id, symbol)
);

create table if not exists public.nc_drawing_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  tool_type text not null,
  style jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name, tool_type)
);

create table if not exists public.nc_pine_scripts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  script_id text not null,
  title text not null,
  code text not null,
  updated_at timestamptz not null default now(),
  unique (user_id, script_id)
);

create table if not exists public.nc_workspace_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  appearance jsonb not null default '{}'::jsonb,
  watchlist_symbols jsonb not null default '[]'::jsonb,
  fav_tools jsonb not null default '[]'::jsonb,
  fav_indicators jsonb not null default '[]'::jsonb,
  custom_timeframes jsonb not null default '[]'::jsonb,
  fav_timeframes jsonb not null default '[]'::jsonb,
  custom_colors jsonb not null default '[]'::jsonb,
  replay_state jsonb,
  workspace_layout jsonb,
  updated_at timestamptz not null default now()
);

alter table public.nc_profiles enable row level security;
alter table public.nc_chart_drawings enable row level security;
alter table public.nc_drawing_templates enable row level security;
alter table public.nc_pine_scripts enable row level security;
alter table public.nc_workspace_prefs enable row level security;

create policy "Users can select own profile" on public.nc_profiles
  for select to authenticated using ((select auth.uid()) = id);
create policy "Users can insert own profile" on public.nc_profiles
  for insert to authenticated with check ((select auth.uid()) = id);
create policy "Users can update own profile" on public.nc_profiles
  for update to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

create policy "Users can select own drawings" on public.nc_chart_drawings
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can insert own drawings" on public.nc_chart_drawings
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update own drawings" on public.nc_chart_drawings
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete own drawings" on public.nc_chart_drawings
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy "Users can select own templates" on public.nc_drawing_templates
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can insert own templates" on public.nc_drawing_templates
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update own templates" on public.nc_drawing_templates
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete own templates" on public.nc_drawing_templates
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy "Users can select own pine scripts" on public.nc_pine_scripts
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can insert own pine scripts" on public.nc_pine_scripts
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update own pine scripts" on public.nc_pine_scripts
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete own pine scripts" on public.nc_pine_scripts
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy "Users can select own workspace prefs" on public.nc_workspace_prefs
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Users can insert own workspace prefs" on public.nc_workspace_prefs
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Users can update own workspace prefs" on public.nc_workspace_prefs
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "Users can delete own workspace prefs" on public.nc_workspace_prefs
  for delete to authenticated using ((select auth.uid()) = user_id);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.nc_profiles (id, display_name, handle, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(coalesce(new.email, 'Trader'), '@', 1)),
    lower(regexp_replace(split_part(coalesce(new.email, 'user_' || left(new.id::text, 8)), '@', 1), '[^a-zA-Z0-9_]', '_', 'g')),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
