import type { Prisma } from '@prisma/client';
import type { AssignedTaskDto } from '@udhay/shared';

export const TASK_INCLUDE = {
  project: { select: { id: true, code: true, title: true } },
  assignee: { select: { id: true, name: true } },
  assignedBy: { select: { id: true, name: true } },
} satisfies Prisma.AssignedTaskInclude;

type TaskRow = Prisma.AssignedTaskGetPayload<{ include: typeof TASK_INCLUDE }>;

/** Open tasks first by due date (undated last), then oldest first. */
export const TASK_ORDER: Prisma.AssignedTaskOrderByWithRelationInput[] = [
  { dueDate: { sort: 'asc', nulls: 'last' } },
  { createdAt: 'asc' },
];

export function toTaskDto(t: TaskRow): AssignedTaskDto {
  return {
    id: t.id,
    title: t.title,
    notes: t.notes,
    dueDate: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : null,
    doneAt: t.doneAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
    project: t.project,
    assignee: t.assignee,
    assignedBy: t.assignedBy,
  };
}
