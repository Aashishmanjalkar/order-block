import { createHmac } from 'node:crypto';

// RFC 6238: SHA-1, 30-second steps, six digits (SmartAPI authenticator codes).
export function generateTotp(secret, now = Date.now()) {
  const value = String(secret).replace(/\s/g, '').toUpperCase().replace(/=+$/, '');
  if (!/^[A-Z2-7]{16,128}$/.test(value)) throw new Error('Invalid TOTP secret configuration.');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, buffer = 0;
  const bytes = [];
  for (const char of value) {
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >>> bits) & 255); }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export function credentialsFromEnv(env = process.env, now = Date.now()) {
  if (env.ANGEL_AUTO_LOGIN !== 'true') return null;
  const apiKey = env.ANGEL_API_KEY?.trim();
  const clientCode = env.ANGEL_CLIENT_CODE?.trim();
  const password = env.ANGEL_MPIN;
  if (!apiKey || !clientCode || !password || !env.ANGEL_TOTP_SECRET?.trim()) {
    throw new Error('Automatic login configuration is incomplete.');
  }
  return { apiKey, clientCode, password, totp: generateTotp(env.ANGEL_TOTP_SECRET, now),
    ...(env.ANGEL_PUBLIC_IP?.trim() ? { publicIp: env.ANGEL_PUBLIC_IP.trim() } : {}) };
}
