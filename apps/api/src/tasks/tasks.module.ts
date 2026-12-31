import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AssignedTaskDto, MyAssignedTasks } from '@udhay/shared';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { AccessService } from '../access/access.service';
import { AuditService } from '../audit/audit.module';
import { CurrentUser, RequirePermissions } from '../common/decorators';
import type { AuthUser } from '../common/types';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.module';
import { TASK_INCLUDE, TASK_ORDER, toTaskDto } from './task-dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RECENT_DONE_DAYS = 7;

class CreateTaskDto {
  @IsString() assigneeId: string;
  @IsString() @MinLength(1) @MaxLength(300) title: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @IsOptional() @IsString() projectId?: string;
  @IsOptional() @Matches(DAY, { message: 'Due date must be YYYY-MM-DD' }) dueDate?: string;
}

class UpdateTaskDto {
  @IsOptional() @IsString() assigneeId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(300) title?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(2000) notes?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY, { message: 'Due date must be YYYY-MM-DD' }) dueDate?: string | null;
}

class SetDoneDto {
  @IsBoolean() done: boolean;
}

function toDay(value: string): Date {
  const day = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('That is not a valid date');
  }
  return day;
}

function dueText(dueDate: Date | null) {
  if (!dueDate) return '';
  return ` · due ${dueDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
}

@Injectable()
export class TasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  private async activeUser(id: string) {
    const user = await this.prisma.user.findFirst({ where: { id, isActive: true, deletedAt: null }, select: { id: true, name: true } });
    if (!user) throw new BadRequestException('Choose an active person to give the task to');
    return user;
  }

  /** A task the user may manage: on a project they can see, or with no project. */
  private async manageable(user: AuthUser, id: string) {
    const task = await this.prisma.assignedTask.findUnique({ where: { id }, include: TASK_INCLUDE });
    if (!task) throw new NotFoundException('Task not found');
    if (task.projectId) await this.access.visibleProject(user, task.projectId);
    return task;
  }

  async mine(user: AuthUser): Promise<MyAssignedTasks> {
    const since = new Date(Date.now() - RECENT_DONE_DAYS * 24 * 60 * 60_000);
    const [open, done] = await Promise.all([
      this.prisma.assignedTask.findMany({ where: { assigneeId: user.id, doneAt: null }, include: TASK_INCLUDE, orderBy: TASK_ORDER }),
      this.prisma.assignedTask.findMany({
        where: { assigneeId: user.id, doneAt: { gte: since } },
        include: TASK_INCLUDE,
        orderBy: { doneAt: 'desc' },
      }),
    ]);
    return { open: open.map(toTaskDto), recentlyDone: done.map(toTaskDto) };
  }

  async forProject(user: AuthUser, projectId: string): Promise<AssignedTaskDto[]> {
    await this.access.visibleProject(user, projectId);
    const tasks = await this.prisma.assignedTask.findMany({
      where: { projectId },
      include: TASK_INCLUDE,
      orderBy: [{ doneAt: { sort: 'asc', nulls: 'first' } }, ...TASK_ORDER],
    });
    return tasks.map(toTaskDto);
  }

  async create(user: AuthUser, dto: CreateTaskDto): Promise<AssignedTaskDto> {
    const title = dto.title.trim();
    if (!title) throw new BadRequestException('Write what needs to be done');
    const assignee = await this.activeUser(dto.assigneeId);
    const project = dto.projectId ? await this.access.visibleProject(user, dto.projectId) : null;
    const task = await this.prisma.assignedTask.create({
      data: {
        title,
        notes: dto.notes?.trim() || null,
        projectId: project?.id ?? null,
        assigneeId: assignee.id,
        assignedById: user.id,
        dueDate: dto.dueDate ? toDay(dto.dueDate) : null,
      },
      include: TASK_INCLUDE,
    });
    await this.audit.log({ actorId: user.id, entity: 'task', entityId: task.id, action: 'assign', data: { assigneeId: assignee.id, projectId: task.projectId } });
    await this.notifications.notify({
      userIds: [assignee.id],
      excludeUserId: user.id,
      type: 'TASK_ASSIGNED',
      url: '/todo',
      title: `New task: ${title}`,
      body: `From ${user.name}${project ? ` · ${project.code} ${project.title}` : ''}${dueText(task.dueDate)}`,
      projectId: task.projectId,
    });
    return toTaskDto(task);
  }

  async update(user: AuthUser, id: string, dto: UpdateTaskDto): Promise<AssignedTaskDto> {
    const task = await this.manageable(user, id);
    const title = dto.title?.trim();
    if (dto.title !== undefined && !title) throw new BadRequestException('Write what needs to be done');
    const assignee = dto.assigneeId && dto.assigneeId !== task.assigneeId ? await this.activeUser(dto.assigneeId) : null;
    const updated = await this.prisma.assignedTask.update({
      where: { id },
      data: {
        ...(title ? { title } : {}),
        ...(dto.notes === undefined ? {} : { notes: dto.notes?.trim() || null }),
        ...(dto.dueDate === undefined ? {} : { dueDate: dto.dueDate ? toDay(dto.dueDate) : null }),
        ...(assignee ? { assigneeId: assignee.id, doneAt: null } : {}),
      },
      include: TASK_INCLUDE,
    });
    await this.audit.log({ actorId: user.id, entity: 'task', entityId: id, action: 'update' });
    if (assignee) {
      await this.notifications.notify({
        userIds: [assignee.id],
        excludeUserId: user.id,
        type: 'TASK_ASSIGNED',
        url: '/todo',
        title: `New task: ${updated.title}`,
        body: `From ${user.name}${updated.project ? ` · ${updated.project.code} ${updated.project.title}` : ''}${dueText(updated.dueDate)}`,
        projectId: updated.projectId,
      });
    }
    return toTaskDto(updated);
  }

  async remove(user: AuthUser, id: string) {
    await this.manageable(user, id);
    await this.prisma.assignedTask.delete({ where: { id } });
    await this.audit.log({ actorId: user.id, entity: 'task', entityId: id, action: 'delete' });
  }

  /** Only the person the task was given to ticks it off. */
  async setDone(user: AuthUser, id: string, done: boolean): Promise<AssignedTaskDto> {
    const task = await this.prisma.assignedTask.findUnique({ where: { id } });
    if (!task || task.assigneeId !== user.id) throw new NotFoundException('Task not found');
    if (!!task.doneAt === done) {
      return toTaskDto(await this.prisma.assignedTask.findUniqueOrThrow({ where: { id }, include: TASK_INCLUDE }));
    }
    const updated = await this.prisma.assignedTask.update({
      where: { id },
      data: { doneAt: done ? new Date() : null },
      include: TASK_INCLUDE,
    });
    await this.audit.log({ actorId: user.id, entity: 'task', entityId: id, action: done ? 'done' : 'reopen' });
    if (done) {
      await this.notifications.notify({
        userIds: [updated.assignedById],
        excludeUserId: user.id,
        type: 'TASK_DONE',
        title: `${user.name} finished: ${updated.title}`,
        body: updated.project ? `${updated.project.code} ${updated.project.title}` : null,
        projectId: updated.projectId,
      });
    }
    return toTaskDto(updated);
  }
}

@ApiTags('tasks')
@ApiBearerAuth()
@Controller()
class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get('tasks/mine')
  mine(@CurrentUser() user: AuthUser) {
    return this.tasks.mine(user);
  }

  @Get('projects/:id/tasks')
  @RequirePermissions('project.view')
  forProject(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.tasks.forProject(user, id);
  }

  @Post('tasks')
  @RequirePermissions('task.assign')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTaskDto) {
    return this.tasks.create(user, dto);
  }

  @Patch('tasks/:id')
  @RequirePermissions('task.assign')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateTaskDto) {
    return this.tasks.update(user, id, dto);
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  @RequirePermissions('task.assign')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.tasks.remove(user, id);
  }

  @Post('tasks/:id/done')
  done(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SetDoneDto) {
    return this.tasks.setDone(user, id, dto.done);
  }
}

@Module({ controllers: [TasksController], providers: [TasksService] })
export class TasksModule {}

