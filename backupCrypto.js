import 'react-native-get-random-values';
import * as Crypto from 'expo-crypto';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes.js';
import { bytesToHex, hexToBytes, utf8ToBytes, bytesToUtf8 } from '@noble/ciphers/utils.js';

const PBKDF2_ITERATIONS = 250000;
const PIN_PBKDF2_ITERATIONS = 150000;
const KEY_LENGTH_BYTES = 32; // AES-256
const SALT_LENGTH_BYTES = 16;
const IV_LENGTH_BYTES = 12;

function assertHex(value, fieldName) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(value)) {
    throw new Error(`Ungültiges Hex-Format in ${fieldName}.`);
  }
  return hexToBytes(value);
}

export async function encryptBackupPayload(plaintextString, password) {
  const saltBytes = await Crypto.getRandomBytesAsync(SALT_LENGTH_BYTES);
  const ivBytes = await Crypto.getRandomBytesAsync(IV_LENGTH_BYTES);

  const keyBytes = pbkdf2(sha256, utf8ToBytes(password), saltBytes, {
    c: PBKDF2_ITERATIONS,
    dkLen: KEY_LENGTH_BYTES,
  });

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const ciphertextBytes = cipher.encrypt(utf8ToBytes(plaintextString));

    return JSON.stringify({
      version: 2,
      kdf: 'PBKDF2-HMAC-SHA256',
      cipher: 'AES-256-GCM',
      iterations: PBKDF2_ITERATIONS,
      salt: bytesToHex(saltBytes),
      iv: bytesToHex(ivBytes),
      ciphertext: bytesToHex(ciphertextBytes),
    });
  } finally {
    keyBytes.fill(0);
  }
}

export async function decryptBackupPayload(fileContent, password) {
  let envelope;
  try {
    envelope = JSON.parse(fileContent);
  } catch {
    throw new Error('Ungültiges Backup-Format (kein gültiges JSON).');
  }

  if (!envelope || envelope.version !== 2 || envelope.cipher !== 'AES-256-GCM') {
    throw new Error('Nicht unterstütztes Backup-Format.');
  }

  const saltBytes = assertHex(envelope.salt, 'salt');
  const ivBytes = assertHex(envelope.iv, 'iv');
  const ciphertextBytes = assertHex(envelope.ciphertext, 'ciphertext');
  const iterations = Number(envelope.iterations) || PBKDF2_ITERATIONS;

  const keyBytes = pbkdf2(sha256, utf8ToBytes(password), saltBytes, {
    c: iterations,
    dkLen: KEY_LENGTH_BYTES,
  });

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const plaintextBytes = cipher.decrypt(ciphertextBytes);
    return bytesToUtf8(plaintextBytes);
  } finally {
    keyBytes.fill(0);
  }
}

export async function encryptWithMasterKey(plaintextString, masterKeyHex) {
  const keyBytes = assertHex(masterKeyHex, 'masterKeyHex');
  const ivBytes = await Crypto.getRandomBytesAsync(IV_LENGTH_BYTES);

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const ciphertextBytes = cipher.encrypt(utf8ToBytes(plaintextString));

    return JSON.stringify({
      v: 1,
      alg: 'AES-256-GCM',
      iv: bytesToHex(ivBytes),
      ciphertext: bytesToHex(ciphertextBytes),
    });
  } finally {
    keyBytes.fill(0);
  }
}

export async function decryptWithMasterKey(envelopeString, masterKeyHex) {
  let envelope;
  try {
    envelope = JSON.parse(envelopeString);
  } catch {
    throw new Error('Ungültiges verschlüsseltes Tresor-Format (JSON).');
  }

  if (!envelope || envelope.v !== 1 || envelope.alg !== 'AES-256-GCM') {
    throw new Error('Ungültiges verschlüsseltes Tresor-Format.');
  }

  const keyBytes = assertHex(masterKeyHex, 'masterKeyHex');
  const ivBytes = assertHex(envelope.iv, 'iv');
  const ciphertextBytes = assertHex(envelope.ciphertext, 'ciphertext');

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const plaintextBytes = cipher.decrypt(ciphertextBytes);
    return bytesToUtf8(plaintextBytes);
  } finally {
    keyBytes.fill(0);
  }
}

export async function createPinVerifier(pin) {
  const saltBytes = await Crypto.getRandomBytesAsync(SALT_LENGTH_BYTES);
  const derived = pbkdf2(sha256, utf8ToBytes(pin), saltBytes, {
    c: PIN_PBKDF2_ITERATIONS,
    dkLen: KEY_LENGTH_BYTES,
  });

  try {
    return JSON.stringify({
      v: 1,
      iterations: PIN_PBKDF2_ITERATIONS,
      salt: bytesToHex(saltBytes),
      hash: bytesToHex(derived),
    });
  } finally {
    derived.fill(0);
  }
}

export function verifyPinVerifier(pin, verifierString) {
  let record;
  try {
    record = JSON.parse(verifierString);
  } catch {
    return false;
  }
  if (!record || !record.salt || !record.hash) return false;

  const saltBytes = assertHex(record.salt, 'salt');
  const expectedHex = record.hash;
  const iterations = Number(record.iterations) || PIN_PBKDF2_ITERATIONS;

  const derived = pbkdf2(sha256, utf8ToBytes(pin), saltBytes, {
    c: iterations,
    dkLen: KEY_LENGTH_BYTES,
  });

  try {
    const actualHex = bytesToHex(derived);
    if (actualHex.length !== expectedHex.length) return false;
    let diff = 0;
    for (let i = 0; i < actualHex.length; i++) {
      diff |= actualHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
    }
    return diff === 0;
  } finally {
    derived.fill(0);
  }
}
