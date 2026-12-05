import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { sendPasswordResetPasscode } from './emailService.js';

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  createdAt: number;
}

interface StoredUser extends PublicUser {
  passwordHash: string;
  passwordSalt: string;
  resetPasscodeHash?: string;
  resetPasscodeSalt?: string;
  resetExpiresAt?: number;
  resetAttempts?: number;
}

const USERS_FILE = path.join(config.dataDir, 'users.json');
const SECRET_FILE = path.join(config.dataDir, '.auth-secret');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSCODE_TTL_MS = 10 * 60 * 1000;
const MAX_RESET_ATTEMPTS = 5;
export const AUTH_COOKIE_NAME = 'auth_token';

mkdirSync(config.dataDir, { recursive: true });

function loadOrCreateSecret(): string {
  if (config.authSecret) return config.authSecret;
  if (existsSync(SECRET_FILE)) {
    const existing = readFileSync(SECRET_FILE, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  writeFileSync(SECRET_FILE, generated, 'utf8');
  return generated;
}

const SESSION_SECRET = loadOrCreateSecret();

async function readUsers(): Promise<StoredUser[]> {
  try {
    const raw = await fs.readFile(USERS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as StoredUser[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeUsers(users: StoredUser[]): Promise<void> {
  await fs.mkdir(config.dataDir, { recursive: true });
  const tmpFile = `${USERS_FILE}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(users, null, 2), 'utf8');
  await fs.rename(tmpFile, USERS_FILE);
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function hashPasscode(passcode: string, salt: string): string {
  return crypto.createHash('sha256').update(`${salt}:${passcode}`).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function toPublicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
  };
}

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function validateEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function createSessionToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      exp: Date.now() + SESSION_TTL_MS,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    if (!decoded.sub || !decoded.exp || Date.now() > decoded.exp) {
      return null;
    }
    return decoded.sub;
  } catch {
    return null;
  }
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(pair.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

export async function getUserFromCookie(cookieHeader: string | undefined): Promise<PublicUser | null> {
  const token = parseCookieValue(cookieHeader, AUTH_COOKIE_NAME);
  if (!token) return null;
  const userId = verifySessionToken(token);
  if (!userId) return null;
  const users = await readUsers();
  const user = users.find((u) => u.id === userId);
  return user ? toPublicUser(user) : null;
}

export async function registerUser(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ user: PublicUser; token: string }> {
  const name = params.name.trim();
  const email = normalizeEmail(params.email);
  const password = params.password;

  if (name.length < 2) {
    throw new Error('Please enter your name (at least 2 characters).');
  }
  if (!validateEmail(email)) {
    throw new Error('Please enter a valid email address.');
  }
  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }

  const users = await readUsers();
  if (users.some((u) => u.email === email)) {
    throw new Error('An account with this email already exists.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const newUser: StoredUser = {
    id: uuidv4(),
    name,
    email,
    passwordSalt: salt,
    passwordHash: hashPassword(password, salt),
    createdAt: Date.now(),
  };

  users.push(newUser);
  await writeUsers(users);

  return {
    user: toPublicUser(newUser),
    token: createSessionToken(newUser.id),
  };
}

export async function loginUser(params: {
  email: string;
  password: string;
}): Promise<{ user: PublicUser; token: string }> {
  const email = normalizeEmail(params.email);
  const password = params.password;

  if (!validateEmail(email) || !password) {
    throw new Error('Please enter your email and password.');
  }

  const users = await readUsers();
  const user = users.find((u) => u.email === email);
  if (!user) {
    throw new Error('Invalid email or password.');
  }

  const candidateHash = hashPassword(password, user.passwordSalt);
  if (!safeEqualHex(candidateHash, user.passwordHash)) {
    throw new Error('Invalid email or password.');
  }

  return {
    user: toPublicUser(user),
    token: createSessionToken(user.id),
  };
}

export async function requestPasswordReset(emailRaw: string): Promise<{
  deliveredBy: 'email' | 'console' | 'none';
  message: string;
}> {
  const email = normalizeEmail(emailRaw);
  if (!validateEmail(email)) {
    throw new Error('Please enter a valid email address.');
  }

  const users = await readUsers();
  const idx = users.findIndex((u) => u.email === email);
  if (idx === -1) {
    throw new Error('No account was found with that email address.');
  }

  const passcode = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');

  users[idx] = {
    ...users[idx],
    resetPasscodeSalt: salt,
    resetPasscodeHash: hashPasscode(passcode, salt),
    resetExpiresAt: Date.now() + PASSCODE_TTL_MS,
    resetAttempts: 0,
  };
  await writeUsers(users);

  const delivery = await sendPasswordResetPasscode({
    toEmail: users[idx].email,
    userName: users[idx].name,
    passcode,
  });

  if (delivery.deliveredBy === 'email') {
    return {
      deliveredBy: 'email',
      message: `A 6-digit verification passcode has been sent to ${users[idx].email}.`,
    };
  }

  return {
    deliveredBy: 'console',
    message:
      'SMTP email is not configured in .env yet — check your backend server terminal for your 6-digit passcode (or add SMTP_* in .env to send real emails).',
  };
}

export async function resetPasswordWithPasscode(params: {
  email: string;
  passcode: string;
  newPassword: string;
}): Promise<{ user: PublicUser; token: string }> {
  const email = normalizeEmail(params.email);
  const passcode = params.passcode.trim();
  const newPassword = params.newPassword;

  if (!validateEmail(email)) {
    throw new Error('Please enter a valid email address.');
  }
  if (!/^\d{6}$/.test(passcode)) {
    throw new Error('Please enter the 6-digit passcode.');
  }
  if (newPassword.length < 6) {
    throw new Error('New password must be at least 6 characters long.');
  }

  const users = await readUsers();
  const idx = users.findIndex((u) => u.email === email);
  if (idx === -1) {
    throw new Error('Invalid email or passcode.');
  }

  const user = users[idx];
  if (!user.resetPasscodeHash || !user.resetPasscodeSalt || !user.resetExpiresAt) {
    throw new Error('No active reset passcode found. Please request a new passcode.');
  }

  if (Date.now() > user.resetExpiresAt) {
    users[idx] = {
      ...user,
      resetPasscodeHash: undefined,
      resetPasscodeSalt: undefined,
      resetExpiresAt: undefined,
      resetAttempts: 0,
    };
    await writeUsers(users);
    throw new Error('This passcode has expired. Please request a new passcode.');
  }

  const attempts = user.resetAttempts ?? 0;
  if (attempts >= MAX_RESET_ATTEMPTS) {
    throw new Error('Too many incorrect passcode attempts. Please request a new passcode.');
  }

  const candidateHash = hashPasscode(passcode, user.resetPasscodeSalt);
  if (!safeEqualHex(candidateHash, user.resetPasscodeHash)) {
    users[idx] = { ...user, resetAttempts: attempts + 1 };
    await writeUsers(users);
    throw new Error('Incorrect passcode. Please check and try again.');
  }

  const newSalt = crypto.randomBytes(16).toString('hex');
  users[idx] = {
    ...user,
    passwordSalt: newSalt,
    passwordHash: hashPassword(newPassword, newSalt),
    resetPasscodeHash: undefined,
    resetPasscodeSalt: undefined,
    resetExpiresAt: undefined,
    resetAttempts: 0,
  };
  await writeUsers(users);

  return {
    user: toPublicUser(users[idx]),
    token: createSessionToken(users[idx].id),
  };
}
