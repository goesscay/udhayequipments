'use client';

import { useQuery } from '@tanstack/react-query';
import type { AssignedTaskDto } from '@udhay/shared';
import { UserPlus } from 'lucide-react';
import { useState } from 'react';
import { AssignTaskSheet, TaskRow } from '@/components/tasks/tasks';
import { Button } from '@/components/ui/button';
import { EmptyState, Skeleton } from '@/components/ui/card';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Tasks given to people on this project: open ones first. */
export function TasksTab({ project }: { project: { id: string; code: string; title: string } }) {
  const { can } = useAuth();
  const [assigning, setAssigning] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ['tasks', 'project', project.id],
    queryFn: () => api<AssignedTaskDto[]>(`/projects/${project.id}/tasks`),
  });

  const open = data?.filter((t) => !t.doneAt) ?? [];
  const done = data?.filter((t) => t.doneAt) ?? [];

  return (
    <div>
      {can('task.assign') && (
        <div className="flex items-center justify-between gap-2 border-b p-4">
          <p className="text-[13px] text-muted">Give someone a task on this project. It shows in their To Do until they finish it.</p>
          <Button variant="secondary" onClick={() => setAssigning(true)}>
            <UserPlus /> Assign task
          </Button>
        </div>
      )}
      <AssignTaskSheet open={assigning} onClose={() => setAssigning(false)} project={project} />

      {isLoading ? (
        <div className="space-y-2 p-4">
          {Array.from({ length: 2 }).map((_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : !data?.length ? (
        <EmptyState title="No tasks on this project yet" />
      ) : (
        <>
          {!!open.length && (
            <ul className="divide-y">
              {open.map((t) => (
                <TaskRow key={t.id} task={t} show="assignee" />
              ))}
            </ul>
          )}
          {!!done.length && (
            <>
              <p className="border-y bg-surface/60 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted">
                Done ({done.length})
              </p>
              <ul className="divide-y">
                {done.map((t) => (
                  <TaskRow key={t.id} task={t} show="assignee" />
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
