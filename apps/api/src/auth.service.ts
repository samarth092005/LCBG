import { Injectable, UnauthorizedException, ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

function loadDotEnvOnce() {
  const candidates = [
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '.env'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) return;
  for (const line of fs.readFileSync(found, 'utf-8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (!(k in process.env)) {
      process.env[k] = v;
    }
  }
}

export type AppRole = 'MAKER' | 'APPROVER' | 'VIEWER';

export function normalizeRole(raw?: string | null): AppRole {
  const up = String(raw || '').trim().toUpperCase();
  if (up === 'APPROVER' || up === 'TREASURY_HEAD' || up === 'CFO' || up === 'ADMIN') return 'APPROVER';
  if (up === 'VIEWER') return 'VIEWER';
  return 'MAKER';
}

export interface AuthAccount {
  email: string;
  name: string;
  role: AppRole;
  companyCode: string;
  doaLimitInr: number;
  passwordHash: string;
  salt: string;
}

function getTokenSecret(): string {
  const fromEnv = (process.env.AUTH_TOKEN_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'test') {
    if (!ephemeralTestSecret) ephemeralTestSecret = crypto.randomBytes(32).toString('hex');
    return ephemeralTestSecret;
  }
  throw new Error('FATAL: AUTH_TOKEN_SECRET is missing. Set AUTH_TOKEN_SECRET in .env before starting the API.');
}

let ephemeralTestSecret = '';

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 32).toString('hex');
}

function makeAccount(email: string, name: string, role: AppRole, doaLimitInr: number, initialPassword: string): AuthAccount {
  const salt = crypto.randomBytes(16).toString('hex');
  return {
    email,
    name,
    role,
    companyCode: '1000',
    doaLimitInr,
    salt,
    passwordHash: hashPassword(initialPassword, salt),
  };
}

@Injectable()
export class AuthService {
  private readonly accounts: Map<string, AuthAccount>;
  private readonly loginAttempts = new Map<string, number[]>();
  private readonly revokedTokens = new Set<string>();
  private static readonly LOGIN_WINDOW_MS = 5 * 60 * 1000;
  private static readonly MAX_LOGIN_ATTEMPTS = 10;

  constructor() {
    loadDotEnvOnce();
    if (process.env.NODE_ENV !== 'test') {
      if (!(process.env.AUTH_TOKEN_SECRET || '').trim()) {
        throw new Error('FATAL: AUTH_TOKEN_SECRET must be set in .env before starting the API.');
      }
      if (!(process.env.DEMO_USER_PASSWORD || '').trim()) {
        throw new Error('FATAL: DEMO_USER_PASSWORD must be set in .env before starting the API.');
      }
    }
    const seedPw = (process.env.DEMO_USER_PASSWORD || '').trim();
    const list: AuthAccount[] = seedPw
      ? [
          // Primary 3-role accounts
          makeAccount('maker@demo.local', 'Amit Kulkarni', 'MAKER', 0, seedPw),
          makeAccount('approver@demo.local', 'Priya Nair', 'APPROVER', 500_000_000, seedPw),
          makeAccount('viewer@demo.local', 'Kavita Shah', 'VIEWER', 0, seedPw),
          // Backward-compatible legacy email aliases mapped to the 3 roles
          makeAccount('cfo@demo.local', 'Rajesh Mehta', 'APPROVER', 500_000_000, seedPw),
          makeAccount('treasury.head@demo.local', 'Priya Nair', 'APPROVER', 500_000_000, seedPw),
          makeAccount('treasury1@demo.local', 'Amit Kulkarni', 'MAKER', 0, seedPw),
          makeAccount('finance@demo.local', 'Vikram Rao', 'MAKER', 0, seedPw),
          makeAccount('projects@demo.local', 'Sunil Patil', 'MAKER', 0, seedPw),
          makeAccount('admin@demo.local', 'Admin', 'APPROVER', 500_000_000, seedPw),
        ]
      : [];
    this.accounts = new Map(list.map((a) => [a.email.toLowerCase(), a]));
  }

  login(email: string, password: string): { token: string; user: Omit<AuthAccount, 'passwordHash' | 'salt'> } {
    if (this.accounts.size === 0) {
      throw new UnauthorizedException('Login disabled: set DEMO_USER_PASSWORD and AUTH_TOKEN_SECRET in .env.');
    }
    const key = (email || '').trim().toLowerCase();
    // SEC-06: Sliding-window rate limit per account (10 attempts / 5 min)
    const now = Date.now();
    const recent = (this.loginAttempts.get(key) || []).filter((t) => now - t < AuthService.LOGIN_WINDOW_MS);
    if (recent.length >= AuthService.MAX_LOGIN_ATTEMPTS) {
      throw new HttpException('Too many login attempts. Please try again in a few minutes.', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.loginAttempts.set(key, recent);

    const acct = this.accounts.get(key);
    if (!acct) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    const candidate = Buffer.from(hashPassword(password || '', acct.salt), 'hex');
    const expected = Buffer.from(acct.passwordHash, 'hex');
    // SEC-13: Guard timingSafeEqual against mismatched buffer lengths
    const ok = candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
    if (!ok) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    this.loginAttempts.delete(key);
    const payload = Buffer.from(
      JSON.stringify({
        email: acct.email,
        role: acct.role,
        name: acct.name,
        companyCode: acct.companyCode,
        exp: Date.now() + 24 * 60 * 60 * 1000,
      }),
    ).toString('base64url');
    const sig = crypto.createHmac('sha256', getTokenSecret()).update(payload).digest('base64url');
    const { passwordHash: _p, salt: _s, ...pub } = acct;
    return { token: `${payload}.${sig}`, user: pub };
  }

  revokeToken(authHeader?: string): void {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return;
    const raw = authHeader.slice(7).trim();
    if (raw) this.revokedTokens.add(raw);
  }

  verifyToken(authHeader?: string): { email: string; role: AppRole; name: string; companyCode: string } | null {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const raw = authHeader.slice(7).trim();
    if (this.revokedTokens.has(raw)) return null;
    const parts = raw.split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expected = crypto.createHmac('sha256', getTokenSecret()).update(payload).digest('base64url');
    if (sig.length !== expected.length) return null;
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
      if (!data.exp || data.exp < Date.now()) return null;
      return { email: data.email, role: normalizeRole(data.role), name: data.name, companyCode: data.companyCode || '1000' };
    } catch {
      return null;
    }
  }

  assertCanWrite(role: string): void {
    if (normalizeRole(role) === 'VIEWER') {
      throw new ForbiddenException('VIEWER role is read-only.');
    }
  }

  assertApprover(role: string, actionLabel = 'this action'): void {
    if (normalizeRole(role) !== 'APPROVER') {
      throw new ForbiddenException(`Only APPROVER role is allowed to perform ${actionLabel}.`);
    }
  }

  assertMakerNotChecker(makerEmail: string, checkerEmail: string, actionLabel = 'approval'): void {
    if (makerEmail && checkerEmail && makerEmail.trim().toLowerCase() === checkerEmail.trim().toLowerCase()) {
      throw new ForbiddenException(`Segregation of duties violation: maker cannot self-approve (${actionLabel}).`);
    }
  }
}
