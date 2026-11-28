import { Body, Controller, Delete, Get, Headers, NotFoundException, Param, Patch, Post, Put, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { pool, transaction } from './db';
import { actor, createUser, ensureRole, passwordMatches, resolveStore, tokenHash } from './security';
import { email, Input, object, oneOf, optionalText, phone, text, uuid } from './validation';

@Controller('api/v1/auth')
@ApiTags('Authentication')
export class AuthController {
  @Post('register')
  async register(@Headers('x-store-code') code: string | undefined, @Body() body: Input) {
    const store = await resolveStore(code);
    const user = await transaction(client => createUser(client, store, body));
    return { id: user.id, email: user.email, phone: user.phone, fullName: user.full_name };
  }

  @Post('login')
  async login(@Headers('x-store-code') code: string | undefined, @Body() body: Input) {
    const store = await resolveStore(code);
    const address = email(body.email);
    const password = text(body.password, 'password', 128);
    const { rows: [user] } = await pool.query(`
      SELECT u.id,u.email,u.phone,u.full_name,u.password_hash,r.code AS role
      FROM iam.users u JOIN iam.store_memberships m ON m.user_id=u.id AND m.store_id=$2 AND m.status='active'
      JOIN iam.roles r ON r.id=m.role_id
      WHERE lower(u.email)=$1 AND u.status='active'
    `, [address, store.id]);
    if (!user || !(await passwordMatches(password, user.password_hash))) throw new UnauthorizedException('Invalid credentials');
    const token = randomBytes(32).toString('hex');
    await transaction(async client => {
      await client.query(`
        INSERT INTO iam.sessions(token_hash,user_id,store_id,expires_at)
        VALUES($1,$2,$3,now()+interval '24 hours')
      `, [tokenHash(`Bearer ${token}`), user.id, store.id]);
      await client.query(`UPDATE iam.users SET last_login_at=now() WHERE id=$1`, [user.id]);
    });
    return { token, expiresInSeconds: 86400, user: { id: user.id, email: user.email, phone: user.phone, fullName: user.full_name, role: user.role } };
  }

  @Delete('session')
  async logout(@Headers('authorization') authorization?: string) {
    await pool.query(`UPDATE iam.sessions SET revoked_at=now() WHERE token_hash=$1`, [tokenHash(authorization)]);
    return { ok: true };
  }
}

@Controller('api/v1/account')
@ApiTags('Customer account')
@ApiBearerAuth('bearerAuth')
export class AccountController {
  @Get()
  async profile(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const store = await resolveStore(code);
    return actor(authorization, store);
  }

  @Patch()
  async updateProfile(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    const fullName = body.fullName === undefined ? undefined : optionalText(body.fullName, 'fullName', 160);
    const mobile = body.phone === undefined ? undefined : phone(body.phone);
    const { rows: [updated] } = await pool.query(`
      UPDATE iam.users SET full_name=COALESCE($2,full_name),phone=COALESCE($3,phone)
      WHERE id=$1 RETURNING id,email,phone,full_name AS "fullName"
    `, [user.id, fullName, mobile]);
    return updated;
  }

  @Get('addresses')
  async addresses(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    return (await pool.query(`
      SELECT id,label,recipient_name AS "recipientName",phone,line1,line2,city,state,
        postal_code AS "postalCode",country_code AS "countryCode",is_default AS "isDefault"
      FROM iam.addresses WHERE store_id=$1 AND user_id=$2 ORDER BY is_default DESC,created_at
    `, [store.id, user.id])).rows;
  }

  @Post('addresses')
  async createAddress(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    return transaction(async client => {
      if (body.isDefault === true) await client.query(`UPDATE iam.addresses SET is_default=false WHERE store_id=$1 AND user_id=$2`, [store.id, user.id]);
      const { rows: [created] } = await client.query(`
        INSERT INTO iam.addresses(store_id,user_id,label,recipient_name,phone,line1,line2,city,state,postal_code,country_code,is_default)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
      `, [store.id, user.id, optionalText(body.label, 'label', 40), text(body.recipientName, 'recipientName', 160),
        phone(body.phone), text(body.line1, 'line1', 240), optionalText(body.line2, 'line2', 240), text(body.city, 'city', 120),
        optionalText(body.state, 'state', 120), text(body.postalCode, 'postalCode', 20),
        String(body.countryCode ?? 'IN').toUpperCase(), body.isDefault === true]);
      return created;
    });
  }

  @Delete('addresses/:id')
  async deleteAddress(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    const result = await pool.query(`DELETE FROM iam.addresses WHERE id=$1 AND store_id=$2 AND user_id=$3`, [uuid(id), store.id, user.id]);
    if (!result.rowCount) throw new NotFoundException('Address not found');
    return { ok: true };
  }

  @Get('preferences')
  async preferences(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    return (await pool.query(`
      SELECT purpose,channel,status,source,occurred_at AS "occurredAt"
      FROM iam.customer_consents WHERE store_id=$1 AND user_id=$2 ORDER BY purpose,channel
    `, [store.id, user.id])).rows;
  }

  @Put('preferences')
  async updatePreferences(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    const preference = object(body.preference, 'preference');
    const purpose = oneOf(preference.purpose, 'purpose', ['transactional', 'marketing'] as const);
    const channel = oneOf(preference.channel, 'channel', ['email', 'sms', 'push', 'whatsapp'] as const);
    const status = oneOf(preference.status, 'status', ['granted', 'denied', 'withdrawn'] as const);
    await pool.query(`
      INSERT INTO iam.customer_consents(store_id,user_id,purpose,channel,status,source)
      VALUES($1,$2,$3,$4,$5,'account')
      ON CONFLICT(store_id,user_id,purpose,channel) DO UPDATE SET status=EXCLUDED.status,source='account',occurred_at=now()
    `, [store.id, user.id, purpose, channel, status]);
    return { purpose, channel, status };
  }

  @Put('devices/:token')
  async registerDevice(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('token') token: string,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    const platform = oneOf(body.platform, 'platform', ['ios', 'android', 'web'] as const);
    await pool.query(`
      INSERT INTO notification.device_endpoints(store_id,user_id,platform,token)
      VALUES($1,$2,$3,$4)
      ON CONFLICT(store_id,token) DO UPDATE SET user_id=EXCLUDED.user_id,platform=EXCLUDED.platform,status='active',last_seen_at=now()
    `, [store.id, user.id, platform, text(token, 'token', 4096)]);
    return { ok: true };
  }
}

export async function bootstrapOwner(storeCode: string, body: Input) {
  const store = await resolveStore(storeCode);
  return transaction(async client => {
    const address = email(body.email);
    const { rows: [existing] } = await client.query(`SELECT id,email FROM iam.users WHERE lower(email)=$1`, [address]);
    let user = existing;
    if (!user) user = await createUser(client, store, body, 'owner');
    const roleId = await ensureRole(client, store.id, 'owner', 'Owner');
    await client.query(`
      INSERT INTO iam.store_memberships(store_id,user_id,role_id) VALUES($1,$2,$3)
      ON CONFLICT(store_id,user_id) DO UPDATE SET role_id=EXCLUDED.role_id,status='active'
    `, [store.id, user.id, roleId]);
    return user;
  });
}
