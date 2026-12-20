import { createDecipheriv } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [, , encrypted, output] = process.argv;
const secret = process.env.NC_BACKUP_ENCRYPTION_KEY ?? '';
if (!encrypted || !output || !/^[0-9a-f]{64}$/i.test(secret)) {
  throw new Error('Set NC_BACKUP_ENCRYPTION_KEY and pass the .ncbackup file and output JSON path.');
}
const contents = await readFile(encrypted);
if (contents.length < 30 || contents[0] !== 1) throw new Error('Unsupported or incomplete backup.');
const decipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), contents.subarray(1, 13));
decipher.setAuthTag(contents.subarray(-16));
const plaintext = Buffer.concat([decipher.update(contents.subarray(13, -16)), decipher.final()]);
await writeFile(output, JSON.stringify(JSON.parse(plaintext.toString('utf8')), null, 2) + '\n', { flag: 'wx', mode: 0o600 });
