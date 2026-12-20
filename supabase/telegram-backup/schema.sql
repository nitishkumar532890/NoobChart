create schema if not exists nc_private;
revoke all on schema nc_private from public, anon, authenticated;

create table public.nc_cloud_workspace (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  entry_key text not null check (
    entry_key in ('noobchart_workspace_v2','noobchart_appearance_v1','noobchart_theme_v1',
      'chart_watchlist_custom_v1','noobchart_fav_tools_v1','noobchart_fav_indicators_v1',
      'noobchart_fav_tfs_v1','noobchart_fav_styles_v1','noobchart_custom_tfs_v1',
      'noobchart_custom_colors_v1','noobchart_saved_replay_v1','noobchart_pine_scripts_v1',
      'noobchart_drawing_templates_v1','noobchart_tool_templates_v1','noobchart_chart_templates_v1',
      'noobchart_ind_templates_v1','noobchart_appearance_templates_v1','noobchart_dpop_pos_v1',
      'noobchart_profile_v1','noobchart_fav_pos_v1','noobchart_fav_open_v1',
      'noobchart_fav_tools_default_empty_v2','noobchart_drawings_by_symbol_v1',
      'noobchart_hide_all_drawings_v1','noobchart_lock_all_drawings_v1',
      'noobchart_chart_palette_light','noobchart_chart_palette_dark',
      'noobchart_ind_name_off_v1','noobchart_pre_tpl_purged_v1',
      'noobchart_alerts_v1','noobchart_session_breaks_v1',
      'noobchart_marketplace_published_v1','noobchart_marketplace_likes_v1')
    or (entry_key like 'csv:%' and length(entry_key) <= 100)),
  contents text check (octet_length(contents) <= 8000000),
  updated_at timestamptz not null default now(),
  primary key (user_id, entry_key)
);
alter table public.nc_cloud_workspace enable row level security;
revoke all on public.nc_cloud_workspace from public, anon, authenticated;
grant select, insert, update on public.nc_cloud_workspace to authenticated;
create policy workspace_owner on public.nc_cloud_workspace for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create table nc_private.backup_queue (
  user_id uuid not null,
  source_table text not null,
  item_key text not null,
  payload jsonb not null,
  revision uuid not null default gen_random_uuid(),
  ready_at timestamptz not null default now(),
  primary key(user_id, source_table, item_key)
);
create index backup_ready on nc_private.backup_queue (ready_at);
alter table nc_private.backup_queue enable row level security;

create function nc_private.queue_backup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  row_data jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  owner_id uuid := coalesce(row_data->>'user_id', row_data->>'id')::uuid;
  item text := coalesce(row_data->>'entry_key', row_data->>'symbol', row_data->>'script_id', row_data->>'id', 'workspace');
begin
  if tg_op = 'UPDATE' and (to_jsonb(old) - 'updated_at') = (row_data - 'updated_at') then return null; end if;
  insert into nc_private.backup_queue(user_id, source_table, item_key, payload)
  values(owner_id, tg_table_name, item, jsonb_build_object(
    'operation', tg_op, 'table', tg_table_name, 'account', owner_id, 'key', item,
    'record', case when tg_op = 'DELETE' then null else row_data - 'telegram_chat_id' end,
    'queued_at', clock_timestamp()))
  on conflict(user_id, source_table, item_key) do update set
    payload=excluded.payload, revision=gen_random_uuid(), ready_at=now();
  return null;
end;
$$;
revoke all on function nc_private.queue_backup() from public, anon, authenticated;

do $$
declare target text;
begin
  foreach target in array array['nc_cloud_workspace','nc_profiles','nc_workspace_prefs','nc_chart_drawings','nc_pine_scripts','nc_drawing_templates']
  loop
    execute format('create trigger nc_backup_change after insert or update or delete on public.%I for each row execute function nc_private.queue_backup()',target);
    execute format($seed$
      insert into nc_private.backup_queue(user_id,source_table,item_key,payload)
      select owner_id,%L,item,jsonb_build_object('operation','SNAPSHOT','table',%L,'account',owner_id,
        'key',item,'record',doc - 'telegram_chat_id','queued_at',clock_timestamp())
      from (select coalesce(doc->>'user_id',doc->>'id')::uuid as owner_id,
        coalesce(doc->>'entry_key',doc->>'symbol',doc->>'script_id',doc->>'id','workspace') as item,doc
        from (select to_jsonb(src) doc from public.%I src) existing) rows_to_seed
      on conflict do nothing
    $seed$,target,target,target);
  end loop;
end $$;

create function public.nc_claim_telegram_backup()
returns table(revision uuid, payload jsonb)
language sql security definer set search_path = '' as $$
  with next as (
    select q.user_id,q.source_table,q.item_key
    from nc_private.backup_queue q where q.ready_at <= now()
    order by q.ready_at limit 1 for update skip locked
  )
  update nc_private.backup_queue q set ready_at = now() + interval '5 minutes'
  from next n where (q.user_id,q.source_table,q.item_key)=(n.user_id,n.source_table,n.item_key)
  returning q.revision,q.payload;
$$;
create function public.nc_finish_telegram_backup(sent_revision uuid) returns boolean
language sql security definer set search_path = '' as $$
  with removed as (delete from nc_private.backup_queue q where q.revision=sent_revision returning 1)
  select exists(select 1 from removed);
$$;
revoke all on function public.nc_claim_telegram_backup() from public, anon, authenticated;
revoke all on function public.nc_finish_telegram_backup(uuid) from public, anon, authenticated;
grant execute on function public.nc_claim_telegram_backup() to service_role;
grant execute on function public.nc_finish_telegram_backup(uuid) to service_role;
