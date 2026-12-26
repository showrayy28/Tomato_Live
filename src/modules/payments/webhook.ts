import { createHmac, timingSafeEqual } from 'crypto';

export const WEBHOOK_TOLERANCE_SECONDS = 300;
const HEX_SHA256_REGEX = /^[0-9a-f]{64}$/i;

export interface ParsedSignatureHeader {
  timestamp: number;
  signatureHex: string;
}

/**
 * Parses X-Signature header in format: "t=<unix_seconds>,v1=<hex_hmac_sha256>".
 * Returns null if missing or malformed.
 */
export function parseSignatureHeader(header: string | undefined): ParsedSignatureHeader | null {
  if (!header || header.trim().length === 0) {
    return null;
  }

  let rawTimestamp: string | undefined;
  let rawSignature: string | undefined;

  for (const part of header.split(',')) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();

    if (key === 't') {
      rawTimestamp = value;
    } else if (key === 'v1') {
      rawSignature = value;
    }
  }

  if (!rawTimestamp || !rawSignature) {
    return null;
  }

  if (!/^\d+$/.test(rawTimestamp)) {
    return null;
  }

  const timestamp = Number(rawTimestamp);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    return null;
  }

  if (!HEX_SHA256_REGEX.test(rawSignature)) {
    return null;
  }

  return {
    timestamp,
    signatureHex: rawSignature,
  };
}

/**
 * Computes HMAC-SHA256 signature over raw UTF-8 bytes formatted as "<t>.<rawBody>".
 */
export function computeWebhookSignature(
  rawBody: Buffer,
  timestamp: number,
  secret: string
): Buffer {
  return createHmac('sha256', secret)
    .update(`${timestamp}.`, 'utf8')
    .update(rawBody)
    .digest();
}

export interface VerifyWebhookResult {
  valid: boolean;
  reason?: 'MALFORMED_HEADER' | 'STALE_TIMESTAMP' | 'SIGNATURE_MISMATCH';
}

/**
 * Verifies payment webhook authenticity, integrity, and freshness.
 * Uses crypto.timingSafeEqual on raw HMAC-SHA256 digest bytes and enforces a 300s window.
 */
export function verifyWebhookSignature(
  rawBody: Buffer,
  header: string | undefined,
  secret: string,
  nowMs: number = Date.now()
): VerifyWebhookResult {
  const parsed = parseSignatureHeader(header);
  if (!parsed) {
    return { valid: false, reason: 'MALFORMED_HEADER' };
  }

  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - parsed.timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
    return { valid: false, reason: 'STALE_TIMESTAMP' };
  }

  const expectedDigest = computeWebhookSignature(rawBody, parsed.timestamp, secret);
  const providedDigest = Buffer.from(parsed.signatureHex, 'hex');

  if (expectedDigest.length !== providedDigest.length) {
    return { valid: false, reason: 'SIGNATURE_MISMATCH' };
  }

  const matches = timingSafeEqual(expectedDigest, providedDigest);
  return matches
    ? { valid: true }
    : { valid: false, reason: 'SIGNATURE_MISMATCH' };
}
