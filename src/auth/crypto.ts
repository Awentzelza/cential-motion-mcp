// src/auth/crypto.ts
//
// Encryption helpers for Motion API keys at rest. Uses node:crypto's
// AES-256-GCM with a random 96-bit nonce per encryption.
//
// Wire format (hex, no separator):
//   nonce_hex (24 chars) || authTag_hex (32 chars) || ciphertext_hex
//
// The 32-byte secret key is provided via ENCRYPTION_KEY env var as 64-char
// hex. Rotating ENCRYPTION_KEY invalidates ALL previously-stored Motion
// keys — there is no key versioning in v1. If/when key rotation is needed,
// add a key-id prefix to the wire format and a re-encryption migration.
//
// We chose node:crypto over libsodium-wrappers because the latter has
// flaky ESM resolution under Node 22 + tsx. AES-256-GCM provides
// equivalent authenticated encryption guarantees.

import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHash,
} from 'node:crypto';

const ALG = 'aes-256-gcm';
const NONCE_BYTES = 12; // 96 bits, GCM-standard
const TAG_BYTES = 16;
const KEY_BYTES = 32;

let cachedKey: Buffer | null = null;

export async function initCrypto(): Promise<void> {
  // No async init needed for node:crypto, but we keep the signature so
  // call sites that awaited initCrypto() continue to work.
  if (cachedKey) return;
  cachedKey = loadKey();
}

function loadKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex) {
    throw new Error('ENCRYPTION_KEY env var is required');
  }
  if (hex.length !== KEY_BYTES * 2) {
    throw new Error(
      `ENCRYPTION_KEY must be ${KEY_BYTES * 2} hex chars (${KEY_BYTES} bytes); got ${hex.length}`,
    );
  }
  const buf = Buffer.from(hex, 'hex');
  if (buf.length !== KEY_BYTES) {
    throw new Error(
      `ENCRYPTION_KEY decoded to ${buf.length} bytes; expected ${KEY_BYTES}`,
    );
  }
  return buf;
}

function getKey(): Buffer {
  if (!cachedKey) cachedKey = loadKey();
  return cachedKey;
}

/**
 * Encrypt a Motion API key for storage.
 * @returns hex string: nonce(24) || tag(32) || ciphertext
 */
export async function encryptMotionKey(plaintext: string): Promise<string> {
  const key = getKey();
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALG, key, nonce);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return nonce.toString('hex') + tag.toString('hex') + enc.toString('hex');
}

/**
 * Decrypt a stored Motion API key.
 * @throws on malformed input or authentication failure (wrong key/tampered).
 */
export async function decryptMotionKey(wire: string): Promise<string> {
  const key = getKey();
  const nonceHexLen = NONCE_BYTES * 2;
  const tagHexLen = TAG_BYTES * 2;
  if (wire.length <= nonceHexLen + tagHexLen) {
    throw new Error('Encrypted wire too short to contain nonce + tag + ciphertext');
  }
  const nonce = Buffer.from(wire.slice(0, nonceHexLen), 'hex');
  const tag = Buffer.from(wire.slice(nonceHexLen, nonceHexLen + tagHexLen), 'hex');
  const ct = Buffer.from(wire.slice(nonceHexLen + tagHexLen), 'hex');
  const decipher = createDecipheriv(ALG, key, nonce);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(ct), decipher.final()]);
  return dec.toString('utf8');
}

/**
 * Generate a cryptographically random opaque bearer token. Returned as
 * hex (64 chars = 32 bytes of entropy).
 */
export async function generateBearerToken(): Promise<string> {
  return randomBytes(32).toString('hex');
}

/**
 * Hash a bearer token for storage. We store only the hash so the raw
 * token doesn't survive a DB compromise — same pattern as password
 * hashing. SHA-256 is fine here because the bearer is already
 * high-entropy (256 bits); we're not doing key-stretching.
 */
export async function hashBearerToken(token: string): Promise<string> {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
