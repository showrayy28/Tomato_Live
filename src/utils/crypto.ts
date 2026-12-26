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
