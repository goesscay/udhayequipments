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
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { TodoItem } from '@prisma/client';
import type { TodoItemDto, TodoPersonDay } from '@udhay/shared';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../common/decorators';
import type { AuthUser } from '../common/types';
import { PrismaService } from '../prisma/prisma.module';
import { TASK_INCLUDE, TASK_ORDER, toTaskDto } from '../tasks/task-dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS_PER_DAY = 50;

class CreateTodoDto {
  @Matches(DAY, { message: 'Date must be YYYY-MM-DD' }) date: string;
  @IsString() @MinLength(1) @MaxLength(500) title: string;
}

class UpdateTodoDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(500) title?: string;
  @IsOptional() @IsBoolean() done?: boolean;
}

/** A calendar day as stored in a DATE column (midnight UTC), from YYYY-MM-DD. */
function toDay(value: string | undefined): Date {
  if (!value || !DAY.test(value)) throw new BadRequestException('Give the date as YYYY-MM-DD');
  const day = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('That is not a valid date');
  }
  return day;
}

function toDto(t: TodoItem): TodoItemDto {
  return {
    id: t.id,
    date: t.date.toISOString().slice(0, 10),
    title: t.title,
    done: t.done,
    doneAt: t.doneAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

const ORDER = [{ position: 'asc' as const }, { createdAt: 'asc' as const }];

@Injectable()
export class TodosService {
  constructor(private readonly prisma: PrismaService) {}

  async mine(user: AuthUser, date: string): Promise<TodoItemDto[]> {
    const items = await this.prisma.todoItem.findMany({ where: { userId: user.id, date: toDay(date) }, orderBy: ORDER });
    return items.map(toDto);
  }

  async create(user: AuthUser, dto: CreateTodoDto): Promise<TodoItemDto> {
    const date = toDay(dto.date);
    const title = dto.title.trim();
    if (!title) throw new BadRequestException('Write what you plan to do');
    const count = await this.prisma.todoItem.count({ where: { userId: user.id, date } });
    if (count >= MAX_ITEMS_PER_DAY) throw new BadRequestException(`A day can have at most ${MAX_ITEMS_PER_DAY} items`);
    const item = await this.prisma.todoItem.create({ data: { userId: user.id, date, title, position: count } });
    return toDto(item);
  }

  /** Only the person who wrote an item may change or remove it. */
  private async own(user: AuthUser, id: string) {
    const item = await this.prisma.todoItem.findFirst({ where: { id, userId: user.id } });
    if (!item) throw new NotFoundException('To-do not found');
    return item;
  }

  async update(user: AuthUser, id: string, dto: UpdateTodoDto): Promise<TodoItemDto> {
    const item = await this.own(user, id);
    const title = dto.title?.trim();
    if (dto.title !== undefined && !title) throw new BadRequestException('Write what you plan to do');
    const updated = await this.prisma.todoItem.update({
      where: { id: item.id },
      data: {
        ...(title ? { title } : {}),
        ...(dto.done === undefined ? {} : { done: dto.done, doneAt: dto.done ? (item.doneAt ?? new Date()) : null }),
      },
    });
    return toDto(updated);
  }

  async remove(user: AuthUser, id: string) {
    const item = await this.own(user, id);
    await this.prisma.todoItem.delete({ where: { id: item.id } });
  }

  /** Every active person's list for the day, including people who haven't written one yet. */
  async everyone(date: string): Promise<TodoPersonDay[]> {
    const day = toDay(date);
    const users = await this.prisma.user.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { name: 'asc' },
      include: {
        role: { select: { name: true } },
        team: { select: { name: true } },
        todoItems: { where: { date: day }, orderBy: ORDER },
        tasksAssigned: { where: { doneAt: null }, include: TASK_INCLUDE, orderBy: TASK_ORDER },
      },
    });
    return users.map((u) => ({
      user: { id: u.id, name: u.name, displayName: u.displayName, role: u.role.name, team: u.team?.name ?? null },
      items: u.todoItems.map(toDto),
      assigned: u.tasksAssigned.map(toTaskDto),
    }));
  }
}

@ApiTags('todos')
@ApiBearerAuth()
@Controller('todos')
class TodosController {
  constructor(private readonly todos: TodosService) {}

  @Get()
  mine(@CurrentUser() user: AuthUser, @Query('date') date: string) {
    return this.todos.mine(user, date);
  }

  @Get('everyone')
  @RequirePermissions('todo.view_all')
  everyone(@Query('date') date: string) {
    return this.todos.everyone(date);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTodoDto) {
    return this.todos.create(user, dto);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: UpdateTodoDto) {
    return this.todos.update(user, id, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.todos.remove(user, id);
  }
}

@Module({ controllers: [TodosController], providers: [TodosService] })
export class TodosModule {}
