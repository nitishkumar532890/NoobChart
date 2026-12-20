const encoder = new TextEncoder();
const env = (name: string) => Deno.env.get(name) ?? '';
const response = (status: number, outcome: string) => Response.json({ outcome }, { status });

async function matchesSecret(actual: string, expected: string) {
  if (!expected || expected.length < 32 || actual.length !== expected.length) return false;
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(s)));
  const [a, b] = await Promise.all([hash(actual), hash(expected)]);
  return a.reduce((diff, value, index) => diff | (value ^ b[index]), 0) === 0;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return response(405, 'method_not_allowed');
  if (!await matchesSecret(request.headers.get('x-noobchart-backup-key') ?? '', env('NC_BACKUP_INVOKE_KEY'))) {
    return response(401, 'unauthorized');
  }

  const token = env('NC_TELEGRAM_BOT_TOKEN');
  const channel = env('NC_TELEGRAM_CHANNEL_ID');
  const hex = env('NC_BACKUP_ENCRYPTION_KEY');
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!/^\d+:[\w-]+$/.test(token) || !/^-100\d+$/.test(channel) || !/^[a-f\d]{64}$/i.test(hex) || !serviceKey) {
    return response(503, 'backup_configuration_missing');
  }

  const key = await crypto.subtle.importKey('raw', new Uint8Array(hex.match(/../g)!.map(value => parseInt(value, 16))),
    { name: 'AES-GCM' }, false, ['encrypt']);

  async function rpc(name: string, body: object) {
    const result = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/${name}`, {
      method: 'POST', headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
    });
    if (!result.ok) throw new Error('Backup database request failed');
    return result.json();
  }

  try {
    // Confirm the bot's destination before claiming any queued data.
    const channelResponse = await fetch(`https://api.telegram.org/bot${token}/getChat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: channel }), signal: AbortSignal.timeout(6000),
    });
    const metadata = await channelResponse.json();
    if (!channelResponse.ok || !metadata.ok || metadata.result?.type !== 'channel'
      || metadata.result?.username || metadata.result?.active_usernames?.length || metadata.result?.linked_chat_id) {
      return response(409, 'private_channel_required');
    }

    for (let sent = 0; sent < 6; sent += 1) {
      const [job] = await rpc('nc_claim_telegram_backup', {});
      if (!job) return response(200, 'queue_drained');
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key,
        encoder.encode(JSON.stringify(job.payload)));
      // File format is version byte, 12-byte IV, then ciphertext with 16-byte GCM tag.
      const file = new Blob([new Uint8Array([1]), iv, ciphertext], { type: 'application/octet-stream' });
      const form = new FormData();
      form.set('chat_id', channel);
      form.set('disable_notification', 'true');
      form.set('document', file, `noobchart-${job.revision}.ncbackup`);
      const sentResponse = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
        method: 'POST', body: form, signal: AbortSignal.timeout(15000),
      });
      if (!sentResponse.ok || !(await sentResponse.json()).ok) return response(502, 'telegram_delivery_failed');
      await rpc('nc_finish_telegram_backup', { sent_revision: job.revision });
    }
    return response(200, 'batch_sent');
  } catch {
    return response(502, 'backups_retained_for_retry');
  }
});
