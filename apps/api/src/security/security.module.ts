import { Controller, Get, HttpCode, Injectable, Module, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type {
  ActiveSession,
  ActivityEntry,
  SecurityOverview,
  UserSecurityRow,
} from '@udhay/shared';
import type { Request } from 'express';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import { CurrentUser, ReqMeta, RequirePermissions } from '../common/decorators';
import type { AuthUser, RequestMeta } from '../common/types';
import { PrismaService } from '../prisma/prisma.module';

/** Non-admins are locked to one device; admins may use several. */
const ADMIN_ROLE_CODES = new Set(['SUPER_ADMIN', 'ADMIN']);
/** Counted as "online" when they did something this recently. */
const ONLINE_WINDOW_MS = 15 * 60_000;

const REFRESH_COOKIE = 'udhay_rt';

@Injectable()
class SecurityService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(): Promise<SecurityOverview> {
    const now = Date.now();
    const users = await this.prisma.user.findMany({
      where: { deletedAt: null },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      include: { role: { select: { code: true, name: true } }, team: { select: { name: true } } },
    });

    const sessions = await this.prisma.refreshToken.groupBy({
      by: ['userId'],
      where: { revokedAt: null, expiresAt: { gt: new Date() } },
      _count: { _all: true },
    });
    const sessionCount = new Map(sessions.map((s) => [s.userId, s._count._all]));

    const activity = await this.prisma.auditLog.groupBy({
      by: ['actorId'],
      where: { actorId: { not: null } },
      _max: { createdAt: true },
    });
    const lastActivity = new Map(activity.map((a) => [a.actorId!, a._max.createdAt]));

    const rows: UserSecurityRow[] = users.map((u) => {
      const last = lastActivity.get(u.id) ?? null;
      const online = !!last && now - last.getTime() < ONLINE_WINDOW_MS;
      const deviceLocked = !ADMIN_ROLE_CODES.has(u.role.code);
      return {
        id: u.id,
        name: u.name,
        displayName: u.displayName,
        employeeCode: u.employeeCode,
        role: u.role.name,
        team: u.team?.name ?? null,
        isActive: u.isActive,
        deviceLocked,
        boundDevice:
          deviceLocked && u.boundDeviceAt
            ? { label: u.boundDeviceLabel, at: u.boundDeviceAt.toISOString() }
            : null,
        lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        lastActivityAt: last?.toISOString() ?? null,
        activeSessions: sessionCount.get(u.id) ?? 0,
        online,
      };
    });

    return {
      users: rows,
      onlineCount: rows.filter((r) => r.online).length,
      generatedAt: new Date().toISOString(),
    };
  }

  async sessions(currentTokenId: string | null): Promise<ActiveSession[]> {
    const rows = await this.prisma.refreshToken.findMany({
      where: { revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { user: { select: { name: true, employeeCode: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      userName: r.user.name,
      employeeCode: r.user.employeeCode,
      deviceLabel: r.userAgent ?? null,
      ip: r.ip,
      createdAt: r.createdAt.toISOString(),
      current: r.id === currentTokenId,
    }));
  }

  async activity(opts: { userId?: string; take?: number }): Promise<ActivityEntry[]> {
    const rows = await this.prisma.auditLog.findMany({
      where: opts.userId ? { actorId: opts.userId } : {},
      orderBy: { createdAt: 'desc' },
      take: Math.min(opts.take ?? 100, 300),
      include: { actor: { select: { name: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      actorId: r.actorId,
      actorName: r.actor?.name ?? null,
      entity: r.entity,
      entityId: r.entityId,
      action: r.action,
      ip: r.ip,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}

@ApiTags('security')
@ApiBearerAuth()
@Controller('security')
class SecurityController {
  constructor(
    private readonly security: SecurityService,
    private readonly auth: AuthService,
  ) {}

  @Get('overview')
  @RequirePermissions('security.monitor')
  overview() {
    return this.security.overview();
  }

  @Get('sessions')
  @RequirePermissions('security.monitor')
  sessions(@Req() req: Request) {
    const currentTokenId = (req.cookies?.[REFRESH_COOKIE] ?? '').split('.')[0] || null;
    return this.security.sessions(currentTokenId);
  }

  @Get('activity')
  @RequirePermissions('security.monitor')
  activity(@Query('userId') userId?: string, @Query('take') take?: string) {
    return this.security.activity({ userId, take: take ? Number(take) : undefined });
  }

  @Post('users/:id/reset-device')
  @RequirePermissions('user.manage')
  @HttpCode(204)
  async resetDevice(@CurrentUser() actor: AuthUser, @Param('id') id: string, @ReqMeta() meta: RequestMeta) {
    await this.auth.resetDevice(id, actor.id, meta);
  }

  @Post('users/:id/sign-out')
  @RequirePermissions('user.manage')
  @HttpCode(204)
  async signOut(@CurrentUser() actor: AuthUser, @Param('id') id: string, @ReqMeta() meta: RequestMeta) {
    await this.auth.signOutUser(id, actor.id, meta);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [SecurityController],
  providers: [SecurityService],
})
export class SecurityModule {}
