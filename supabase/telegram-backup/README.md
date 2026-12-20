# NoobChart cloud sync and Telegram backups

Supabase is the live data store for signed-in charts. Telegram is an encrypted backup destination. Each queued item represents the latest pending change to one account record, and the worker retries failed deliveries. Telegram is not consulted when loading charts. Market feeds, third-party auth tokens, passwords and OTPs are outside the backup. A backup is not an account login or a full database recovery. Telegram may contain older encrypted records until you remove them from the channel.

## Activation

1. Create a bot by sending /newbot to the official @BotFather. Create a private Telegram channel dedicated to backups. Add the bot as an administrator with permission to post messages. Keep the channel private and avoid linking a discussion group.
2. Obtain the channel's numeric ID, beginning with -100. With a new private bot, post a message in the channel and read the bot's getUpdates response using the official Bot API from your terminal. Read channel_post.chat.id. Keep the bot token out of screenshots and chat.
3. Generate two independent random values using openssl rand -hex 32 twice. Keep the encryption key in your password manager. Loss of that key makes those Telegram files unreadable.
4. In Supabase Edge Functions Secrets, set NC_TELEGRAM_BOT_TOKEN to the BotFather token, NC_TELEGRAM_CHANNEL_ID to the numeric channel ID, NC_BACKUP_ENCRYPTION_KEY to one generated value, and NC_BACKUP_INVOKE_KEY to the other.
5. In Supabase Vault, add a secret named nc_backup_invoke_key with exactly the same value as NC_BACKUP_INVOKE_KEY. The scheduled worker runs every two minutes and does nothing until the Vault entry exists.
6. Make one account change in the chart, such as adding a favorite or drawing. Check the private Telegram channel for a .ncbackup file. Only claim the setup is working after that file arrives and decrypts.

## Recovery

Download the encrypted file. With the encryption key supplied privately through the NC_BACKUP_ENCRYPTION_KEY environment variable, run:

    node decrypt.mjs noobchart-EXAMPLE.ncbackup recovered.json

The output identifies the account, table, record and operation. Apply recovered data only after reviewing it and confirming the intended account and order. This package includes offline decryption. Restoring from Telegram is a manual recovery operation.

## Workspace scope

The signed-in chart sync layer covers the serialized chart workspace, chart appearance, watchlist, drawings and drawing templates, Pine drafts, favorites, custom intervals and saved replay state. An imported CSV above 8 MB stays local. Existing guest chart settings can be copied into empty account settings using Import local workspace. Import CSV again to move a guest CSV into the signed-in account. Cloud changes are pulled when a signed-in chart opens. Simultaneous edits to the same workspace item use the most recent successful write.

schema.sql, schedule.sql and telegram-backup.ts are retained as deployment sources. Apply migrations before deploying the function, and deploy with JWT verification disabled because this particular worker verifies its own private invocation secret before touching data.
