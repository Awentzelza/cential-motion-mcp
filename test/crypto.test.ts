// test/crypto.test.ts
//
// Round-trip tests for libsodium secretbox-based Motion key encryption.

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

// Set ENCRYPTION_KEY before importing crypto module so it picks it up.
process.env.ENCRYPTION_KEY =
  '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';

const {
  encryptMotionKey,
  decryptMotionKey,
  generateBearerToken,
  hashBearerToken,
  initCrypto,
} = await import('../src/auth/crypto.js');

describe('crypto', () => {
  before(async () => {
    await initCrypto();
  });

  it('encrypts and decrypts a Motion key losslessly', async () => {
    const plaintext = 'mk_test_abcdef1234567890_motion_api_key';
    const wire = await encryptMotionKey(plaintext);
    assert.ok(wire.length > plaintext.length);
    const back = await decryptMotionKey(wire);
    assert.equal(back, plaintext);
  });

  it('produces a different ciphertext for the same plaintext each call (random nonce)', async () => {
    const a = await encryptMotionKey('same-key');
    const b = await encryptMotionKey('same-key');
    assert.notEqual(a, b);
  });

  it('throws on tampered ciphertext', async () => {
    const wire = await encryptMotionKey('mk_test_value');
    // Flip a byte in the ciphertext (not the nonce).
    const tampered =
      wire.slice(0, -4) + (wire.slice(-4) === 'abcd' ? '1234' : 'abcd');
    await assert.rejects(() => decryptMotionKey(tampered));
  });

  it('generates 64-char hex bearer tokens', async () => {
    const t1 = await generateBearerToken();
    const t2 = await generateBearerToken();
    assert.equal(t1.length, 64);
    assert.match(t1, /^[0-9a-f]{64}$/);
    assert.notEqual(t1, t2);
  });

  it('hashes bearer tokens consistently and to 64 hex chars', async () => {
    const bearer = await generateBearerToken();
    const h1 = await hashBearerToken(bearer);
    const h2 = await hashBearerToken(bearer);
    assert.equal(h1, h2);
    assert.equal(h1.length, 64);
  });
});
