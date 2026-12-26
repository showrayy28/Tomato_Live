import { createHash } from 'crypto';
import { compare, hash } from 'bcryptjs';

const BCRYPT_SALT_ROUNDS = 10;

// Dummy bcrypt hash used to equalize timing when a login email does not exist
const DUMMY_PASSWORD_HASH =
  '$2b$10$CwTycUXWue0Thq9StjUM0uJ8l4aO6L3d6jR2c/7lC4X3j/8rF5a2e';

/**
 * Hash a plaintext password using bcryptjs (cost factor 10).
 */
export async function hashPassword(password: string): Promise<string> {
  return hash(password, BCRYPT_SALT_ROUNDS);
}

/**
 * Compare a plaintext password against a stored bcrypt hash.
 */
export async function comparePassword(
  password: string,
  passwordHash: string
): Promise<boolean> {
  return compare(password, passwordHash);
}

/**
 * Performs a dummy bcrypt comparison to mitigate user-enumeration timing leaks.
 */
export async function consumeDummyPasswordCheck(password: string): Promise<void> {
  await compare(password, DUMMY_PASSWORD_HASH);
}

/**
 * Recursively sorts object keys (while preserving array order) and omits undefined
 * properties so semantically identical JSON payloads produce identical fingerprints.
 */
function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }

  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }

  return value;
}

/**
 * Compute a deterministic SHA-256 hex digest for an arbitrary JSON-like payload.
 */
export function hashRequest(body: unknown): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(body));
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}
