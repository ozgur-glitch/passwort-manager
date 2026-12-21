import 'react-native-get-random-values';
import * as Crypto from 'expo-crypto';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes.js';
import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';

const PBKDF2_ITERATIONS = 120000;
const PIN_PBKDF2_ITERATIONS = 100000;
const KEY_LENGTH_BYTES = 32; // AES-256
const SALT_LENGTH_BYTES = 16;
const IV_LENGTH_BYTES = 12;

function encodeUtf8(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let codePoint = str.charCodeAt(i);
    if (codePoint >= 0xd800 && codePoint <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b1 = bytes[i];
    if (b1 < 0x80) {
      out += String.fromCharCode(b1);
      i += 1;
    } else if (b1 >= 0xc2 && b1 <= 0xdf && i + 1 < bytes.length) {
      const b2 = bytes[i + 1];
      if ((b2 & 0xc0) !== 0x80) throw new Error('Ungültige UTF-8-Sequenz.');
      out += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
      i += 2;
    } else if (b1 >= 0xe0 && b1 <= 0xef && i + 2 < bytes.length) {
      const b2 = bytes[i + 1];
      const b3 = bytes[i + 2];
      if ((b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        throw new Error('Ungültige UTF-8-Sequenz.');
      }
      out += String.fromCharCode(
        ((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)
      );
      i += 3;
    } else if (b1 >= 0xf0 && b1 <= 0xf4 && i + 3 < bytes.length) {
      const b2 = bytes[i + 1];
      const b3 = bytes[i + 2];
      const b4 = bytes[i + 3];
      if ((b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80 || (b4 & 0xc0) !== 0x80) {
        throw new Error('Ungültige UTF-8-Sequenz.');
      }
      const codePoint =
        ((b1 & 0x07) << 18) |
        ((b2 & 0x3f) << 12) |
        ((b3 & 0x3f) << 6) |
        (b4 & 0x3f) -
        0x10000;
      out += String.fromCharCode(
        0xd800 + ((codePoint >> 10) & 0x3ff),
        0xdc00 + (codePoint & 0x3ff)
      );
      i += 4;
    } else {
      throw new Error('Ungültige UTF-8-Bytes.');
    }
  }
  return out;
}

function assertHex(value, fieldName) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length % 2 !== 0 ||
    !/^[0-9a-fA-F]+$/.test(value)
  ) {
    throw new Error(`Ungültiges Hex-Format in ${fieldName}.`);
  }
  return hexToBytes(value);
}

export async function encryptBackupPayload(plaintextString, password) {
  const saltBytes = await Crypto.getRandomBytesAsync(SALT_LENGTH_BYTES);
  const ivBytes = await Crypto.getRandomBytesAsync(IV_LENGTH_BYTES);

  const keyBytes = pbkdf2(sha256, encodeUtf8(password), saltBytes, {
    c: PBKDF2_ITERATIONS,
    dkLen: KEY_LENGTH_BYTES,
  });

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const ciphertextBytes = cipher.encrypt(encodeUtf8(plaintextString));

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

  const keyBytes = pbkdf2(sha256, encodeUtf8(password), saltBytes, {
    c: iterations,
    dkLen: KEY_LENGTH_BYTES,
  });

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const plaintextBytes = cipher.decrypt(ciphertextBytes);
    return decodeUtf8(plaintextBytes);
  } finally {
    keyBytes.fill(0);
  }
}

export async function encryptWithMasterKey(plaintextString, masterKeyHex) {
  const keyBytes = assertHex(masterKeyHex, 'masterKeyHex');
  const ivBytes = await Crypto.getRandomBytesAsync(IV_LENGTH_BYTES);

  try {
    const cipher = gcm(keyBytes, ivBytes);
    const ciphertextBytes = cipher.encrypt(encodeUtf8(plaintextString));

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
    return decodeUtf8(plaintextBytes);
  } finally {
    keyBytes.fill(0);
  }
}

export async function createPinVerifier(pin) {
  const saltBytes = await Crypto.getRandomBytesAsync(SALT_LENGTH_BYTES);
  const derived = pbkdf2(sha256, encodeUtf8(pin), saltBytes, {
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

  const derived = pbkdf2(sha256, encodeUtf8(pin), saltBytes, {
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
