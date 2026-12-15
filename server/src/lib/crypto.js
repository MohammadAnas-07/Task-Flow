// @ts-check
const crypto = require('crypto');
const logger = require('./logger');

const ALGORITHM = 'aes-256-gcm';

const getSecretKey = () => {
  const secret = process.env.ENCRYPTION_SECRET;
  if (!secret) throw new Error('ENCRYPTION_SECRET is not set');
  return crypto.createHash('sha256').update(secret).digest(); // Always 32 bytes
};

/**
 * Encrypt a plaintext string using AES-256-GCM
 */
/** @param {string | null | undefined} text */
const encryptToken = (text) => {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getSecretKey(), iv);
  
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  // Format: iv:authTag:encrypted
  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
};

/**
 * Decrypt an encrypted token string using AES-256-GCM
 */
/** @param {string | null | undefined} encryptedData */
const decryptToken = (encryptedData) => {
  if (!encryptedData) return null;
  try {
    const parts = encryptedData.split(':');
    if (parts.length !== 3) return null;

    const iv = Buffer.from(parts[0], 'hex');
    const authTag = Buffer.from(parts[1], 'hex');
    const encryptedText = parts[2];

    const decipher = crypto.createDecipheriv(ALGORITHM, getSecretKey(), iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedText, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch (err) {
    logger.error({ err }, 'Decryption failed');
    return null;
  }
};

module.exports = {
  encryptToken,
  decryptToken,
};
