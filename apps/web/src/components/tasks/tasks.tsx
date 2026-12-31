'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AssignedTaskDto, Paginated, ProjectListItem } from '@udhay/shared';
import { Check, Pencil, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Sheet } from '@/components/ui/sheet';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface DirectoryUser {
  id: string;
  name: string;
  displayName: string | null;
  team: { code: string; name: string } | null;
}

/** YYYY-MM-DD in the device's own time zone. */
export function localDay(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function shortDate(day: string) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Refreshes every list that shows assigned tasks. */
export function useRefreshTasks() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['tasks'] });
    qc.invalidateQueries({ queryKey: ['todos'] });
  };
}

function DueBadge({ task }: { task: AssignedTaskDto }) {
  if (!task.dueDate) return null;
  if (task.doneAt) return <span className="text-muted">due {shortDate(task.dueDate)}</span>;
  const today = localDay();
  if (task.dueDate < today) return <Badge tone="red">overdue · {shortDate(task.dueDate)}</Badge>;
  if (task.dueDate === today) return <Badge tone="amber">due today</Badge>;
  return <Badge tone="neutral">due {shortDate(task.dueDate)}</Badge>;
}

/**
 * One assigned task. The person it was given to can tick it off; people who can assign tasks can
 * edit or remove it. `show` picks which name to show: who gave it, or who has it.
 */
export function TaskRow({ task, show = 'assignedBy', compact }: { task: AssignedTaskDto; show?: 'assignedBy' | 'assignee'; compact?: boolean }) {
  const { user, can } = useAuth();
  const refresh = useRefreshTasks();
  const [editing, setEditing] = useState(false);
  const mine = user?.id === task.assignee.id;
  const canManage = can('task.assign');

  const toggle = useMutation({
    mutationFn: () => api(`/tasks/${task.id}/done`, { method: 'POST', json: { done: !task.doneAt } }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api(`/tasks/${task.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Task removed');
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const done = !!task.doneAt;
  const box = cn(
    'mt-0.5 grid shrink-0 place-items-center rounded border transition-colors',
    compact ? 'size-4' : 'size-5',
    done ? 'border-ok bg-ok text-white' : 'border-ink/30',
  );

  return (
    <li className={cn('flex items-start gap-3', compact ? 'text-[13px]' : 'px-3 py-2.5 md:px-4')}>
      {mine ? (
        <button
          onClick={() => toggle.mutate()}
          disabled={toggle.isPending}
          className={cn(box, !done && 'hover:border-brand')}
          aria-label={done ? 'Mark as not done' : 'Mark as done'}
        >
          {done && <Check className={compact ? 'size-3' : 'size-3.5'} />}
        </button>
      ) : (
        <span className={box} aria-label={done ? 'Done' : 'Not done'}>
          {done && <Check className={compact ? 'size-3' : 'size-3.5'} />}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className={cn('break-words', !compact && 'text-[14px]', done && 'text-muted line-through')}>{task.title}</p>
        {task.notes && !compact && <p className="mt-0.5 whitespace-pre-wrap break-words text-[12px] text-muted">{task.notes}</p>}
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
          {task.project && (
            <Link href={`/projects/${task.project.id}`} className="font-medium text-brand-600 hover:underline">
              {task.project.code}
            </Link>
          )}
          <span>{show === 'assignedBy' ? `from ${task.assignedBy.name}` : `for ${task.assignee.name}`}</span>
          <DueBadge task={task} />
        </div>
      </div>
      {canManage && !compact && (
        <div className="flex shrink-0">
          <button onClick={() => setEditing(true)} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Edit task">
            <Pencil className="size-4" />
          </button>
          <button
            onClick={() => confirm(`Remove the task "${task.title}"?`) && remove.mutate()}
            disabled={remove.isPending}
            className="rounded-md p-1.5 text-muted hover:bg-bad/5 hover:text-bad"
            aria-label="Remove task"
          >
            <Trash2 className="size-4" />
          </button>
        </div>
      )}
      {editing && <AssignTaskSheet open onClose={() => setEditing(false)} task={task} />}
    </li>
  );
}

/** Create a task (optionally fixed to a project or person), or edit one when `task` is given. */
export function AssignTaskSheet({
  open,
  onClose,
  task,
  project,
  assigneeId,
}: {
  open: boolean;
  onClose: () => void;
  task?: AssignedTaskDto;
  project?: { id: string; code: string; title: string };
  assigneeId?: string;
}) {
  const refresh = useRefreshTasks();
  const people = useQuery({
    queryKey: ['users', 'directory'],
    queryFn: () => api<DirectoryUser[]>('/users/directory'),
    enabled: open,
  });

  const [who, setWho] = useState(task?.assignee.id ?? assigneeId ?? '');
  const [title, setTitle] = useState(task?.title ?? '');
  const [notes, setNotes] = useState(task?.notes ?? '');
  const [due, setDue] = useState(task?.dueDate ?? '');
  const [picked, setPicked] = useState(task?.project ?? project ?? null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (!open) return;
    setWho(task?.assignee.id ?? assigneeId ?? '');
    setTitle(task?.title ?? '');
    setNotes(task?.notes ?? '');
    setDue(task?.dueDate ?? '');
    setPicked(task?.project ?? project ?? null);
    setSearch('');
  }, [open, task, project, assigneeId]);

  const term = search.trim();
  const projects = useQuery({
    queryKey: ['projects', 'pick', term],
    queryFn: () => api<Paginated<ProjectListItem>>(`/projects?status=ACTIVE&pageSize=6&search=${encodeURIComponent(term)}`),
    enabled: open && !task && !project && !picked && term.length >= 2,
  });

  const save = useMutation({
    mutationFn: () =>
      task
        ? api(`/tasks/${task.id}`, {
            method: 'PATCH',
            json: { assigneeId: who, title: title.trim(), notes: notes.trim() || null, dueDate: due || null },
          })
        : api('/tasks', {
            method: 'POST',
            json: {
              assigneeId: who,
              title: title.trim(),
              notes: notes.trim() || undefined,
              dueDate: due || undefined,
              projectId: picked?.id,
            },
          }),
    onSuccess: () => {
      toast.success(task ? 'Task updated' : 'Task assigned');
      refresh();
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const fixedProject = !!task || !!project;

  return (
    <Sheet open={open} onClose={onClose} title={task ? 'Edit task' : 'Assign a task'}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (who && title.trim()) save.mutate();
        }}
      >
        <Field label="Give to">
          <Select value={who} onChange={(e) => setWho(e.target.value)} required>
            <option value="">Choose a person…</option>
            {(people.data ?? []).map((u) => (
              <option key={u.id} value={u.id}>
                {u.displayName || u.name}
                {u.team ? ` · ${u.team.name}` : ''}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Task">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} placeholder="What needs to be done?" required />
        </Field>

        <Field label="Details (optional)">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} />
        </Field>

        <Field label="Due date (optional)">
          <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>

        {fixedProject ? (
          picked && (
            <p className="text-[13px] text-muted">
              Project: <span className="font-medium text-ink">{picked.code}</span> {picked.title}
            </p>
          )
        ) : picked ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[13px]">
            <span className="min-w-0 truncate">
              <span className="font-medium">{picked.code}</span> {picked.title}
            </span>
            <button type="button" onClick={() => setPicked(null)} className="rounded p-1 text-muted hover:bg-surface" aria-label="Remove project">
              <X className="size-4" />
            </button>
          </div>
        ) : (
          <Field label="Project (optional)" hint="Type at least 2 letters of the code, title or customer.">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search active projects" />
            {term.length >= 2 && (
              <ul className="mt-1 divide-y rounded-lg border text-[13px]">
                {projects.isLoading ? (
                  <li className="px-3 py-2 text-muted">Searching…</li>
                ) : !projects.data?.items.length ? (
                  <li className="px-3 py-2 text-muted">No matching active project</li>
                ) : (
                  projects.data.items.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => setPicked({ id: p.id, code: p.code, title: p.title })}
                        className="w-full px-3 py-2 text-left hover:bg-surface"
                      >
                        <span className="font-medium">{p.code}</span> {p.title}
                        <span className="text-muted"> · {p.customer.name}</span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
            )}
          </Field>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!who || !title.trim()}>
            {task ? 'Save' : 'Assign'}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
