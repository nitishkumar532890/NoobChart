// Run with Node after posting a new message to the bot's private channel.
const token = process.env.NC_TELEGRAM_BOT_TOKEN ?? '';
if (!/^\d+:[\w-]+$/.test(token)) {
  console.error('Set NC_TELEGRAM_BOT_TOKEN privately before running this script.');
  process.exit(1);
}
try {
  const response = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { signal: AbortSignal.timeout(10_000) });
  const body = await response.json();
  if (!response.ok || !body.ok) throw new Error('Telegram request failed');
  const channels = new Map();
  for (const update of body.result) {
    const chat = update.channel_post?.chat;
    if (chat?.type === 'channel' && !chat.username) channels.set(chat.id, chat.title);
  }
  if (!channels.size) console.error('No private channel post found. Post in your channel and try again.');
  for (const [id, title] of channels) console.log(id, title);
} catch {
  console.error('Could not read Telegram updates. Check the bot token and confirm this new bot has no webhook.');
  process.exitCode = 1;
}
