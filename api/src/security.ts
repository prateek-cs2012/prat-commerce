import { ConflictException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { PoolClient } from 'pg';
import { pool } from './db';
import { email, Input, phone, text } from './validation';

const derive = promisify(scrypt);

export type Store = {
  id: string;
  code: string;
  name: string;
  vertical: string;
  default_locale: string;
  default_currency: string;
  default_timezone: string;
};

export type Actor = {
  id: string;
  email: string;
  phone: string | null;
  fullName: string | null;
  role: string;
  storeId: string;
};

export const staffRoles = ['owner', 'store_manager', 'fulfillment', 'support'] as const;

export async function resolveStore(code?: string): Promise<Store> {
  const selected = (code || process.env.STORE_CODE || 'stride').trim().toLowerCase();
  const { rows: [store] } = await pool.query<Store>(`
    SELECT id,code,name,vertical,default_locale,default_currency,default_timezone
    FROM core.stores WHERE code=$1 AND status='active'
  `, [selected]);
  if (!store) throw new NotFoundException('Store not found');
  return store;
}

export function tokenHash(authorization?: string): string {
  const token = authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1] ?? '';
  return createHash('sha256').update(token).digest('hex');
}

export function opaqueHash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export async function actor(authorization: string | undefined, store: Store, allowed: readonly string[] = []): Promise<Actor> {
  const { rows: [record] } = await pool.query(`
    SELECT u.id,u.email,u.phone,u.full_name,m.store_id,r.code AS role
    FROM iam.sessions s
    JOIN iam.users u ON u.id=s.user_id AND u.status='active'
    JOIN iam.store_memberships m ON m.user_id=u.id AND m.store_id=$2 AND m.status='active'
    JOIN iam.roles r ON r.id=m.role_id
    WHERE s.token_hash=$1 AND s.store_id=$2 AND s.expires_at>now() AND s.revoked_at IS NULL
  `, [tokenHash(authorization), store.id]);
  if (!record) throw new UnauthorizedException('Authentication required');
  if (allowed.length && !allowed.includes(record.role)) throw new ForbiddenException('Insufficient permission');
  return {
    id: record.id,
    email: record.email,
    phone: record.phone,
    fullName: record.full_name,
    role: record.role,
    storeId: record.store_id,
  };
}

export async function optionalActor(authorization: string | undefined, store: Store): Promise<Actor | null> {
  if (!authorization) return null;
  return actor(authorization, store);
}

export async function passwordHash(password: string, salt = randomBytes(16).toString('hex')): Promise<string> {
  return salt + ':' + (await derive(password, salt, 64) as Buffer).toString('hex');
}

export async function passwordMatches(candidate: string, stored?: string | null): Promise<boolean> {
  const fallback = '00000000000000000000000000000000:' + '0'.repeat(128);
  const target = stored ?? fallback;
  const computed = await passwordHash(candidate, target.split(':')[0]);
  return timingSafeEqual(Buffer.from(target), Buffer.from(computed)) && Boolean(stored);
}

export async function ensureRole(client: PoolClient, storeId: string, code: string, name: string): Promise<string> {
  const { rows: [role] } = await client.query(`
    INSERT INTO iam.roles(store_id,code,name,is_system) VALUES($1,$2,$3,true)
    ON CONFLICT (store_id,code) DO UPDATE SET name=EXCLUDED.name
    RETURNING id
  `, [storeId, code, name]);
  return role.id;
}

export async function createUser(client: PoolClient, store: Store, body: Input, roleCode = 'customer') {
  const address = email(body.email);
  const secret = await passwordHash(text(body.password, 'password', 128, 12));
  const mobile = phone(body.phone);
  const fullName = body.fullName == null ? null : text(body.fullName, 'fullName', 160);
  const { rows: [created] } = await client.query(`
    INSERT INTO iam.users(email,phone,password_hash,full_name)
    VALUES($1,$2,$3,$4)
    ON CONFLICT DO NOTHING
    RETURNING id,email,phone,full_name
  `, [address, mobile, secret, fullName]);
  if (!created) throw new ConflictException('Email or phone is already registered');
  const roleName = roleCode === 'owner' ? 'Owner' : roleCode === 'customer' ? 'Customer' : roleCode;
  const roleId = await ensureRole(client, store.id, roleCode, roleName);
  await client.query(`
    INSERT INTO iam.store_memberships(store_id,user_id,role_id) VALUES($1,$2,$3)
  `, [store.id, created.id, roleId]);
  if (roleCode === 'customer') {
    await client.query(`INSERT INTO iam.customer_profiles(store_id,user_id) VALUES($1,$2)`, [store.id, created.id]);
  }
  return created;
}
