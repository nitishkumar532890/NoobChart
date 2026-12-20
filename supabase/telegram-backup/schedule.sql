create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('noobchart-telegram-backups', '*/2 * * * *', $job$
  select net.http_post(
    url := 'https://wpoqajgxanexuqryeoxa.supabase.co/functions/v1/noobchart-telegram-backup',
    headers := jsonb_build_object('Content-Type','application/json','x-noobchart-backup-key',secret.decrypted_secret),
    body := '{}'::jsonb
  )
  from vault.decrypted_secrets secret
  where secret.name = 'nc_backup_invoke_key'
  limit 1;
$job$);
