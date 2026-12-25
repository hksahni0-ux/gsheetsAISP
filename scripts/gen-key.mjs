// Generates a manifest "key" so the unpacked extension has a stable ID (needed for the Google OAuth client).
// Prints the base64 public key and the resulting extension ID. The private key is discarded: it is only
// needed for publishing a .crx, which the Chrome Web Store does for you.
import { generateKeyPairSync, createHash } from 'node:crypto';

const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const der = publicKey.export({ type: 'spki', format: 'der' });
const id = [...createHash('sha256').update(der).digest('hex').slice(0, 32)]
  .map((h) => String.fromCharCode(97 + parseInt(h, 16)))
  .join('');
console.log(JSON.stringify({ key: der.toString('base64'), extensionId: id }, null, 2));
