'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActivityEntry, SecurityOverview, UserSecurityRow } from '@udhay/shared';
import { LogOut, Monitor, RefreshCw, Search, ShieldCheck, Smartphone } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/app-shell';
import { Badge, Card, EmptyState, Skeleton } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn, formatDate, timeAgo } from '@/lib/utils';

/** Friendly wording for the audit actions that matter to an admin watching sign-ins. */
const ACTION_LABELS: Record<string, string> = {
  login: 'Signed in',
  login_blocked_device: 'Blocked sign-in from a new device',
  device_reset: 'Device lock reset',
  force_signout: 'Signed out by an admin',
  session_ended_other_device: 'Signed out on another device (device lock)',
  password_changed: 'Changed password',
  refresh_token_reuse: 'Session reuse detected',
};

function actionLabel(e: ActivityEntry) {
  return ACTION_LABELS[e.action] ?? `${e.action.replace(/_/g, ' ')} · ${e.entity}`;
}

export default function SecurityPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'people' | 'activity'>('people');
  const [q, setQ] = useState('');
  const manage = can('user.manage');

  const { data, isLoading } = useQuery({
    queryKey: ['security', 'overview'],
    queryFn: () => api<SecurityOverview>('/security/overview'),
    refetchInterval: 20_000,
  });

  const { data: activity, isLoading: activityLoading } = useQuery({
    queryKey: ['security', 'activity'],
    queryFn: () => api<ActivityEntry[]>('/security/activity'),
    refetchInterval: 20_000,
    enabled: tab === 'activity',
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['security'] });

  const resetDevice = useMutation({
    mutationFn: (u: UserSecurityRow) => api(`/security/users/${u.id}/reset-device`, { method: 'POST' }),
    onSuccess: (_r, u) => {
      refresh();
      toast.success(`${u.name} can now sign in on a new device`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const signOut = useMutation({
    mutationFn: (u: UserSecurityRow) => api(`/security/users/${u.id}/sign-out`, { method: 'POST' }),
    onSuccess: (_r, u) => {
      refresh();
      toast.success(`${u.name} signed out of every device`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows = useMemo(() => {
    const list = data?.users ?? [];
    const needle = q.trim().toLowerCase();
    if (!needle) return list;
    return list.filter((u) =>
      [u.name, u.displayName, u.employeeCode, u.role, u.team].some((v) => v?.toLowerCase().includes(needle)),
    );
  }, [data, q]);

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Monitoring"
        subtitle="Who is signed in, on which device, and what they have been doing"
        action={
          <Button variant="secondary" size="sm" onClick={refresh} aria-label="Refresh">
            <RefreshCw className="size-4" />
            <span className="hidden sm:inline">Refresh</span>
          </Button>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="Online now" value={data?.onlineCount ?? 0} tone="green" icon={ShieldCheck} />
        <Stat label="People" value={data?.users.length ?? 0} icon={Monitor} />
        <Stat
          label="Active sessions"
          value={(data?.users ?? []).reduce((n, u) => n + u.activeSessions, 0)}
          icon={Smartphone}
        />
      </div>

      <div className="mb-3 flex w-fit gap-1 rounded-lg border bg-white p-1 text-[13px]">
        {(['people', 'activity'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'rounded-md px-4 py-1.5 font-medium capitalize',
              tab === t ? 'bg-brand-50 text-brand-600' : 'text-muted',
            )}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'people' ? (
        <>
          <div className="relative mb-3 sm:w-72">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
            <Input placeholder="Search name, code, team" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
          </div>

          {isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-20" />
              ))}
            </div>
          ) : !rows.length ? (
            <Card>
              <EmptyState title="No people" hint="Nobody matches your search." />
            </Card>
          ) : (
            <Card className="divide-y overflow-hidden">
              {rows.map((u) => (
                <PersonRow
                  key={u.id}
                  u={u}
                  manage={manage}
                  onReset={() => {
                    if (confirm(`Reset the device lock for ${u.name}? They will be signed out and the next device they use becomes their device.`)) {
                      resetDevice.mutate(u);
                    }
                  }}
                  onSignOut={() => {
                    if (confirm(`Sign ${u.name} out of every device now?`)) signOut.mutate(u);
                  }}
                  busy={
                    (resetDevice.isPending && resetDevice.variables?.id === u.id) ||
                    (signOut.isPending && signOut.variables?.id === u.id)
                  }
                />
              ))}
            </Card>
          )}
        </>
      ) : activityLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : !activity?.length ? (
        <Card>
          <EmptyState title="No activity yet" hint="Sign-ins and actions will show here." />
        </Card>
      ) : (
        <Card className="divide-y overflow-hidden">
          {activity.map((e) => (
            <div key={e.id} className="flex items-start gap-3 px-4 py-2.5">
              <span
                className={cn(
                  'mt-1.5 size-2 shrink-0 rounded-none',
                  e.action === 'login_blocked_device' ||
                    e.action === 'refresh_token_reuse' ||
                    e.action === 'session_ended_other_device'
                    ? 'bg-bad'
                    : e.action === 'login'
                      ? 'bg-ok'
                      : 'bg-line',
                )}
              />
              <div className="min-w-0 flex-1">
                <p className="text-[13px]">
                  <span className="font-medium">{e.actorName ?? 'Someone'}</span> · {actionLabel(e)}
                </p>
                <p className="text-[11px] text-muted" title={formatDate(e.createdAt, true)}>
                  {timeAgo(e.createdAt)}
                  {e.ip ? ` · ${e.ip}` : ''}
                </p>
              </div>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
  icon: Icon,
}: {
  label: string;
  value: number;
  tone?: 'green';
  icon: typeof Monitor;
}) {
  return (
    <Card className="flex items-center gap-3 p-3">
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-none', tone === 'green' ? 'bg-ok/10 text-ok' : 'bg-surface text-muted')}>
        <Icon className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-lg font-semibold leading-none tabular">{value}</span>
        <span className="block text-[11px] text-muted">{label}</span>
      </span>
    </Card>
  );
}

function PersonRow({
  u,
  manage,
  onReset,
  onSignOut,
  busy,
}: {
  u: UserSecurityRow;
  manage: boolean;
  onReset: () => void;
  onSignOut: () => void;
  busy: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <span
        className={cn('size-2.5 shrink-0 rounded-none', u.online ? 'bg-ok' : 'bg-line')}
        title={u.online ? 'Online' : 'Offline'}
        aria-label={u.online ? 'Online' : 'Offline'}
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-[14px] font-medium">
          <span className="truncate">{u.displayName || u.name}</span>
          {!u.isActive && <Badge tone="neutral">Disabled</Badge>}
        </p>
        <p className="truncate text-[12px] text-muted">
          {[u.employeeCode, u.role, u.team].filter(Boolean).join(' · ')}
        </p>
      </div>

      <div className="min-w-0 basis-full text-[12px] sm:basis-56">
        {u.deviceLocked ? (
          u.boundDevice ? (
            <span className="flex items-center gap-1.5 text-ink">
              <Smartphone className="size-3.5 shrink-0 text-muted" />
              <span className="truncate">{u.boundDevice.label ?? 'A device'}</span>
            </span>
          ) : (
            <span className="text-muted">No device locked yet</span>
          )
        ) : (
          <span className="text-muted">Admin · any device</span>
        )}
        <span className="block text-[11px] text-muted">
          {u.lastActivityAt ? `Active ${timeAgo(u.lastActivityAt)}` : u.lastLoginAt ? `Last in ${timeAgo(u.lastLoginAt)}` : 'Never signed in'}
          {u.activeSessions ? ` · ${u.activeSessions} session${u.activeSessions === 1 ? '' : 's'}` : ''}
        </span>
      </div>

      {manage && (
        <div className="flex shrink-0 gap-1.5">
          {u.deviceLocked && u.boundDevice && (
            <Button variant="secondary" size="sm" onClick={onReset} disabled={busy} title="Let them move to a new device">
              <RefreshCw className="size-3.5" />
              <span className="hidden sm:inline">Reset device</span>
            </Button>
          )}
          {u.activeSessions > 0 && (
            <Button variant="danger" size="sm" onClick={onSignOut} disabled={busy} title="Sign out of every device">
              <LogOut className="size-3.5" />
              <span className="hidden sm:inline">Sign out</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
