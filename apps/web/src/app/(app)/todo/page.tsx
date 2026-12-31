'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MyAssignedTasks, TodoItemDto, TodoPersonDay } from '@udhay/shared';
import { Check, ChevronLeft, ChevronRight, Pencil, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/app-shell';
import { AssignTaskSheet, TaskRow } from '@/components/tasks/tasks';
import { Button } from '@/components/ui/button';
import { Badge, Card, EmptyState, Skeleton } from '@/components/ui/card';
import { Input } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/utils';

/** YYYY-MM-DD in the phone or computer's own time zone. */
function localDay(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function shiftDay(day: string, by: number) {
  const [y, m, d] = day.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + by));
}

function dayLabel(day: string) {
  const today = localDay();
  if (day === today) return 'Today';
  if (day === shiftDay(today, -1)) return 'Yesterday';
  if (day === shiftDay(today, 1)) return 'Tomorrow';
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

export default function TodoPage() {
  const { can } = useAuth();
  const canSeeAll = can('todo.view_all');
  const [day, setDay] = useState(localDay);
  const [view, setView] = useState<'mine' | 'everyone'>('mine');
  const showing = canSeeAll ? view : 'mine';
  const [assigning, setAssigning] = useState(false);

  return (
    <>
      <PageHeader
        title="To Do"
        subtitle={showing === 'mine' ? 'Write down what you are working on each day' : "Everyone's plan for the day"}
        action={
          can('task.assign') && (
            <Button variant="secondary" onClick={() => setAssigning(true)}>
              <UserPlus /> Assign task
            </Button>
          )
        }
      />
      <AssignTaskSheet open={assigning} onClose={() => setAssigning(false)} />

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        {canSeeAll ? (
          <div className="inline-flex rounded-lg border bg-white p-0.5 text-[13px]">
            {(['mine', 'everyone'] as const).map((v) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={cn(
                  'rounded-md px-3 py-1.5 font-medium transition-colors',
                  view === v ? 'bg-brand text-white' : 'text-muted hover:text-ink',
                )}
              >
                {v === 'mine' ? 'My list' : 'Everyone'}
              </button>
            ))}
          </div>
        ) : (
          <span />
        )}
        <DayPicker day={day} onChange={setDay} />
      </div>

      {showing === 'mine' ? (
        <div className="space-y-4">
          <AssignedToMe />
          <MyList day={day} />
        </div>
      ) : (
        <Everyone day={day} />
      )}
    </>
  );
}

function DayPicker({ day, onChange }: { day: string; onChange: (d: string) => void }) {
  const today = localDay();
  return (
    <div className="flex items-center gap-1.5">
      <Button variant="secondary" size="sm" onClick={() => onChange(shiftDay(day, -1))} aria-label="Previous day">
        <ChevronLeft />
      </Button>
      <label className="relative">
        <span className="block min-w-36 rounded-lg border bg-white px-3 py-1.5 text-center text-[13px] font-medium">
          {dayLabel(day)}
        </span>
        <input
          type="date"
          value={day}
          onChange={(e) => e.target.value && onChange(e.target.value)}
          className="absolute inset-0 cursor-pointer opacity-0"
          aria-label="Pick a date"
        />
      </label>
      <Button variant="secondary" size="sm" onClick={() => onChange(shiftDay(day, 1))} aria-label="Next day">
        <ChevronRight />
      </Button>
      {day !== today && (
        <Button variant="ghost" size="sm" onClick={() => onChange(today)}>
          Today
        </Button>
      )}
    </div>
  );
}

/** Tasks an admin gave this person. Open ones stay here, whatever day is picked, until done. */
function AssignedToMe() {
  const { data } = useQuery({
    queryKey: ['tasks', 'mine'],
    queryFn: () => api<MyAssignedTasks>('/tasks/mine'),
    refetchInterval: 60_000,
  });
  const [showDone, setShowDone] = useState(false);
  if (!data || (!data.open.length && !data.recentlyDone.length)) return null;

  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <h2 className="text-[12px] font-semibold uppercase tracking-wide text-muted">
          Assigned to you <span className="tabular">({data.open.length})</span>
        </h2>
        {!!data.recentlyDone.length && (
          <button onClick={() => setShowDone((v) => !v)} className="text-[12px] font-medium text-brand-600 hover:underline">
            {showDone ? 'Hide done' : `Show done (${data.recentlyDone.length})`}
          </button>
        )}
      </div>
      {data.open.length ? (
        <ul className="divide-y">
          {data.open.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-[13px] text-muted">All assigned tasks are done.</p>
      )}
      {showDone && (
        <ul className="divide-y border-t bg-surface/50">
          {data.recentlyDone.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function MyList({ day }: { day: string }) {
  const qc = useQueryClient();
  const key = ['todos', 'mine', day];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => api<TodoItemDto[]>(`/todos?date=${day}`) });
  const [text, setText] = useState('');

  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['todos', 'everyone', day] });
  };
  const add = useMutation({
    mutationFn: (title: string) => api<TodoItemDto>('/todos', { method: 'POST', json: { date: day, title } }),
    onSuccess: () => {
      setText('');
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const items = data ?? [];
  const done = items.filter((i) => i.done).length;

  return (
    <Card className="overflow-hidden">
      <form
        className="flex gap-2 border-b p-3 md:p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add.mutate(text.trim());
        }}
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={500}
          placeholder={day === localDay() ? 'What are you doing today?' : 'Add a task for this day'}
          aria-label="New to-do"
        />
        <Button type="submit" loading={add.isPending} disabled={!text.trim()}>
          <Plus /> Add
        </Button>
      </form>
      {isLoading ? (
        <div className="space-y-2 p-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : !items.length ? (
        <EmptyState title="Nothing planned for this day" hint="Add the work you plan to do. The Super Admin can see your list." />
      ) : (
        <>
          <ul className="divide-y">
            {items.map((item) => (
              <TodoRow key={item.id} item={item} onChange={refresh} />
            ))}
          </ul>
          <p className="border-t px-4 py-2.5 text-[12px] text-muted">
            {done} of {items.length} done
          </p>
        </>
      )}
    </Card>
  );
}

function TodoRow({ item, onChange }: { item: TodoItemDto; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);

  const update = useMutation({
    mutationFn: (body: { title?: string; done?: boolean }) => api(`/todos/${item.id}`, { method: 'PATCH', json: body }),
    onSuccess: () => {
      setEditing(false);
      onChange();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api(`/todos/${item.id}`, { method: 'DELETE' }),
    onSuccess: onChange,
    onError: (e: Error) => toast.error(e.message),
  });

  if (editing) {
    return (
      <li className="px-3 py-2 md:px-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) update.mutate({ title: title.trim() });
          }}
        >
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={500} autoFocus aria-label="Edit to-do" />
          <Button type="submit" size="sm" loading={update.isPending} disabled={!title.trim()} aria-label="Save">
            <Check />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setTitle(item.title);
              setEditing(false);
            }}
            aria-label="Cancel"
          >
            <X />
          </Button>
        </form>
      </li>
    );
  }

  return (
    <li className="flex items-center gap-3 px-3 py-2.5 md:px-4">
      <button
        onClick={() => update.mutate({ done: !item.done })}
        disabled={update.isPending}
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded border transition-colors',
          item.done ? 'border-ok bg-ok text-white' : 'border-ink/30 hover:border-brand',
        )}
        aria-label={item.done ? 'Mark as not done' : 'Mark as done'}
      >
        {item.done && <Check className="size-3.5" />}
      </button>
      <span className={cn('min-w-0 flex-1 break-words text-[14px]', item.done && 'text-muted line-through')}>{item.title}</span>
      <button onClick={() => setEditing(true)} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Edit">
        <Pencil className="size-4" />
      </button>
      <button
        onClick={() => remove.mutate()}
        disabled={remove.isPending}
        className="rounded-md p-1.5 text-muted hover:bg-bad/5 hover:text-bad"
        aria-label="Delete"
      >
        <Trash2 className="size-4" />
      </button>
    </li>
  );
}

function Everyone({ day }: { day: string }) {
  const { can } = useAuth();
  const [assignTo, setAssignTo] = useState<string | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ['todos', 'everyone', day],
    queryFn: () => api<TodoPersonDay[]>(`/todos/everyone?date=${day}`),
    refetchInterval: 60_000,
  });

  if (isLoading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
    );
  }

  const people = data ?? [];
  const withList = people.filter((p) => p.items.length || p.assigned.length);
  const without = people.filter((p) => !p.items.length && !p.assigned.length);

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted">
        <span className="font-medium text-ink">{withList.length}</span> of {people.length} people have a list or open tasks for{' '}
        {day === localDay() ? 'today' : dayLabel(day)}.
      </p>

      {!withList.length ? (
        <Card>
          <EmptyState title="No lists for this day yet" />
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {withList.map((p) => {
            const done = p.items.filter((i) => i.done).length;
            return (
              <Card key={p.user.id} className="overflow-hidden">
                <div className="flex items-start justify-between gap-2 border-b px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{p.user.displayName || p.user.name}</p>
                    <p className="truncate text-[12px] text-muted">
                      {p.user.role}
                      {p.user.team ? ` · ${p.user.team}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {!!p.items.length && (
                      <Badge tone={done === p.items.length ? 'green' : 'neutral'}>
                        {done}/{p.items.length} done
                      </Badge>
                    )}
                    {can('task.assign') && (
                      <button
                        onClick={() => setAssignTo(p.user.id)}
                        className="rounded-md p-1 text-muted hover:bg-surface hover:text-ink"
                        aria-label={`Assign a task to ${p.user.displayName || p.user.name}`}
                      >
                        <UserPlus className="size-4" />
                      </button>
                    )}
                  </div>
                </div>
                {!!p.assigned.length && (
                  <div className="border-b px-4 py-3">
                    <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                      Assigned, open ({p.assigned.length})
                    </p>
                    <ul className="space-y-2">
                      {p.assigned.map((t) => (
                        <TaskRow key={t.id} task={t} compact />
                      ))}
                    </ul>
                  </div>
                )}
                {!!p.items.length && (
                <ul className="space-y-1.5 px-4 py-3">
                  {p.items.map((i) => (
                    <li key={i.id} className="flex items-start gap-2 text-[13px]">
                      <span
                        className={cn(
                          'mt-0.5 grid size-4 shrink-0 place-items-center rounded border',
                          i.done ? 'border-ok bg-ok text-white' : 'border-ink/30',
                        )}
                      >
                        {i.done && <Check className="size-3" />}
                      </span>
                      <span className={cn('min-w-0 break-words', i.done && 'text-muted line-through')}>{i.title}</span>
                    </li>
                  ))}
                </ul>
                )}
              </Card>
            );
          })}
        </div>
      )}

      <AssignTaskSheet open={!!assignTo} onClose={() => setAssignTo(null)} assigneeId={assignTo ?? undefined} />

      {!!without.length && (
        <Card className="px-4 py-3">
          <p className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-muted">
            No list yet <span className="tabular">({without.length})</span>
          </p>
          <p className="text-[13px] text-muted">{without.map((p) => p.user.displayName || p.user.name).join(', ')}</p>
        </Card>
      )}
    </div>
  );
}
