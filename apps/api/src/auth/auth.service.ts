import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { hash, verify } from '@node-rs/argon2';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { normalizePhone, type AuthResponse } from '@udhay/shared';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.module';
import type { RequestMeta } from '../common/types';
import { NotificationsService } from '../notifications/notifications.service';
import { RecipientsService } from '../notifications/recipients.service';
import { PrismaService } from '../prisma/prisma.module';

export interface IssuedSession extends AuthResponse {
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** These roles may sign in on any number of devices; everyone else is locked to one. */
const ADMIN_ROLE_CODES = new Set(['SUPER_ADMIN', 'ADMIN']);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A short, human label for the device, from its browser's user-agent. */
function deviceLabel(userAgent?: string): string | null {
  if (!userAgent) return null;
  const os = /Android/i.test(userAgent)
    ? 'Android'
    : /iPhone|iPad|iOS/i.test(userAgent)
      ? 'iPhone / iPad'
      : /Windows/i.test(userAgent)
        ? 'Windows'
        : /Mac OS X|Macintosh/i.test(userAgent)
          ? 'Mac'
          : /Linux/i.test(userAgent)
            ? 'Linux'
            : 'device';
  const browser = /Edg\//i.test(userAgent)
    ? 'Edge'
    : /Chrome\//i.test(userAgent)
      ? 'Chrome'
      : /Firefox\//i.test(userAgent)
        ? 'Firefox'
        : /Safari\//i.test(userAgent)
          ? 'Safari'
          : 'browser';
  return `${browser} on ${os}`;
}

// Verified against when the login is unknown, so login timing doesn't reveal which accounts exist.
const dummyHash = hash(randomBytes(16).toString('hex'));

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly recipients: RecipientsService,
  ) {}

  /** `login` is an email, an employee code (e.g. EMP005) or a mobile number. */
  async login(login: string, password: string, meta: RequestMeta): Promise<IssuedSession> {
    const id = login.trim();
    const phone = /^[+\d\s-]{7,20}$/.test(id) ? normalizePhone(id) : null;
    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [
          ...(id.includes('@') ? [{ email: id.toLowerCase() }] : [{ employeeCode: id.toUpperCase() }]),
          ...(phone ? [{ phone }] : []),
        ],
      },
      include: { role: { select: { code: true } } },
    });
    const valid = await verify(user?.passwordHash ?? (await dummyHash), password).catch(() => false);
    if (!user || !valid || !user.isActive) {
      throw new UnauthorizedException('Invalid login or password');
    }

    await this.enforceDeviceLock(user, meta);

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.audit.log({ actorId: user.id, entity: 'user', entityId: user.id, action: 'login', ip: meta.ip });
    return this.issue(user.id, meta);
  }

  /**
   * Non-admins may be signed in on a single device. The first device they use is remembered;
   * a sign-in from any other device is blocked and the admins are alerted. One successful sign-in
   * always leaves exactly one live session. Admins skip all of this.
   */
  private async enforceDeviceLock(
    user: {
      id: string;
      name: string;
      boundDeviceId: string | null;
      boundDeviceLabel: string | null;
      role: { code: string };
    },
    meta: RequestMeta,
  ) {
    if (ADMIN_ROLE_CODES.has(user.role.code)) return;

    const deviceId = meta.deviceId;
    if (!user.boundDeviceId) {
      // First sign-in: this device becomes the one the account is locked to.
      if (deviceId) {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { boundDeviceId: deviceId, boundDeviceLabel: deviceLabel(meta.userAgent), boundDeviceAt: new Date() },
        });
      }
    } else if (!deviceId || deviceId !== user.boundDeviceId) {
      await this.audit.log({
        actorId: user.id,
        entity: 'user',
        entityId: user.id,
        action: 'login_blocked_device',
        ip: meta.ip,
        data: { attemptedDevice: deviceLabel(meta.userAgent), boundDevice: user.boundDeviceLabel ?? null },
      });
      await this.alertAdminsOfNewDevice(user, meta);
      throw new ForbiddenException({
        statusCode: 403,
        code: 'DEVICE_LOCKED',
        message:
          'This account is already signed in on another device. Ask an administrator to reset your device before signing in here.',
      });
    }

    // One device, one live session: drop any earlier sessions before issuing the new one.
    await this.revokeAll(user.id);
  }

  private async alertAdminsOfNewDevice(user: { id: string; name: string }, meta: RequestMeta) {
    const admins = await this.recipients.admins();
    if (!admins.length) return;
    const from = deviceLabel(meta.userAgent) ?? 'an unknown device';
    await this.notifications.notify({
      userIds: admins,
      type: 'SECURITY_ALERT',
      title: `Blocked sign-in for ${user.name}`,
      body: `A sign-in was blocked on ${from}${meta.ip ? ` (IP ${meta.ip})` : ''}. ${user.name} is locked to another device; reset it from Monitoring if this was them.`,
    });
  }

  /** An admin frees a user to move to a new device: clears the lock and ends their sessions. */
  async resetDevice(userId: string, actorId: string, meta: RequestMeta) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new BadRequestException('User not found');
    await this.prisma.user.update({
      where: { id: userId },
      data: { boundDeviceId: null, boundDeviceLabel: null, boundDeviceAt: null },
    });
    await this.revokeAll(userId);
    await this.audit.log({ actorId, entity: 'user', entityId: userId, action: 'device_reset', ip: meta.ip });
  }

  /** An admin force-signs-out a user from every device. */
  async signOutUser(userId: string, actorId: string, meta: RequestMeta) {
    await this.revokeAll(userId);
    await this.audit.log({ actorId, entity: 'user', entityId: userId, action: 'force_signout', ip: meta.ip });
  }

  /**
   * Locks existing non-admins to a device without forcing a fresh sign-in: the device they are
   * actively using binds on its next token refresh, and any other device the account is still
   * signed in on is signed out the next time it refreshes. Admins, and clients that send no
   * device id, are left alone.
   */
  private async enforceDeviceOnRefresh(tokenId: string, userId: string, meta: RequestMeta) {
    const deviceId = meta.deviceId;
    if (!deviceId) return;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { boundDeviceId: true, role: { select: { code: true } } },
    });
    if (!user || ADMIN_ROLE_CODES.has(user.role.code)) return;

    if (!user.boundDeviceId) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { boundDeviceId: deviceId, boundDeviceLabel: deviceLabel(meta.userAgent), boundDeviceAt: new Date() },
      });
      return;
    }
    if (deviceId === user.boundDeviceId) return;

    // A device other than the one this account is locked to: end its session.
    await this.prisma.refreshToken.updateMany({
      where: { id: tokenId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({
      actorId: userId,
      entity: 'user',
      entityId: userId,
      action: 'session_ended_other_device',
      ip: meta.ip,
    });
    throw new UnauthorizedException({
      statusCode: 401,
      code: 'DEVICE_LOCKED',
      message: 'Signed out: this account is locked to another device.',
    });
  }

  /** Rotates the refresh token. Re-use of an already rotated token revokes every session of that user. */
  async refresh(raw: string | undefined, meta: RequestMeta): Promise<IssuedSession> {
    const [id, secret] = (raw ?? '').split('.');
    if (!id || !secret) throw new UnauthorizedException();

    const token = await this.prisma.refreshToken.findUnique({ where: { id } });
    if (!token || !safeEqual(token.tokenHash, sha256(secret))) throw new UnauthorizedException();

    if (token.revokedAt) {
      await this.revokeAll(token.userId);
      await this.audit.log({
        actorId: token.userId, entity: 'user', entityId: token.userId,
        action: 'refresh_token_reuse', ip: meta.ip,
      });
      throw new UnauthorizedException();
    }
    if (token.expiresAt < new Date()) throw new UnauthorizedException('Session expired');

    await this.enforceDeviceOnRefresh(token.id, token.userId, meta);

    const session = await this.issue(token.userId, meta);
    const newId = session.refreshToken.split('.')[0];
    await this.prisma.refreshToken.update({
      where: { id: token.id },
      data: { revokedAt: new Date(), replacedById: newId },
    });
    return session;
  }

  async logout(raw: string | undefined) {
    const [id] = (raw ?? '').split('.');
    if (id) {
      await this.prisma.refreshToken.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
  }

  /** Replaces the user's password, ends every other session and returns a fresh one. */
  async changePassword(userId: string, current: string, next: string, meta: RequestMeta): Promise<IssuedSession> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await verify(user.passwordHash, current).catch(() => false))) {
      throw new BadRequestException('Your current password is not correct');
    }
    if (current === next) throw new BadRequestException('Choose a different password');
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await hash(next), mustChangePassword: false },
    });
    await this.revokeAll(userId);
    await this.audit.log({ actorId: userId, entity: 'user', entityId: userId, action: 'password_changed', ip: meta.ip });
    return this.issue(userId, meta);
  }

  revokeAll(userId: string) {
    return this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async issue(userId: string, meta: RequestMeta): Promise<IssuedSession> {
    const user = await this.access.loadAuthUser(userId);
    if (!user) throw new UnauthorizedException();

    const secret = randomBytes(32).toString('base64url');
    const days = Number(this.config.get('REFRESH_TTL_DAYS', 30));
    const refreshExpiresAt = new Date(Date.now() + days * 86_400_000);
    const row = await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: sha256(secret),
        expiresAt: refreshExpiresAt,
        ip: meta.ip,
        userAgent: meta.userAgent,
        deviceId: meta.deviceId,
      },
    });

    return {
      accessToken: await this.jwt.signAsync({ sub: userId }),
      user: this.access.toSession(user),
      refreshToken: `${row.id}.${secret}`,
      refreshExpiresAt,
    };
  }
}

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
