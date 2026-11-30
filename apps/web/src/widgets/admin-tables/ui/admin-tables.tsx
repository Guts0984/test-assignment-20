'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { api, failureOf, must } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Badge, Banner, Button, Empty, Spinner } from '@/shared/ui';

const Table = ({ head, children, empty }: { head: readonly string[]; children: ReactNode; empty: boolean }) => (
  <div className="overflow-x-auto rounded-md border border-line bg-surface">
    <table className="w-full min-w-[32rem] text-left text-sm">
      <thead className="border-b border-line text-xs uppercase text-muted"><tr>{head.map((h) => <th key={h} className="px-3 py-2">{h}</th>)}</tr></thead>
      <tbody className="divide-y divide-line">{children}</tbody>
    </table>
    {empty ? <Empty>Nothing here.</Empty> : null}
  </div>
);
const short = (id: string | null): string => (id ? id.slice(0, 8) : '—');
const at = (iso: string | null): string => (iso ? new Date(iso).toLocaleString() : '—');
const REFRESH = 3000;

const Instances = () => {
  const q = useQuery({ queryKey: ['admin', 'instances'], queryFn: async () => must(await api.GET('/api/admin/instances')), refetchInterval: REFRESH });
  return (
    <Table head={['Copy', 'Address', 'Last heartbeat', 'State']} empty={!q.data?.length}>
      {q.data?.map((i) => <tr key={i.id}><td className="px-3 py-2 font-mono">{i.id}</td><td className="px-3 py-2">{i.addr}</td><td className="px-3 py-2">{at(i.heartbeatAt)}</td><td className="px-3 py-2"><Badge tone={i.live ? 'ok' : 'danger'}>{i.live ? 'live' : 'gone'}</Badge></td></tr>)}
    </Table>
  );
};

const Leases = () => {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'leases'], queryFn: async () => must(await api.GET('/api/admin/leases', { params: { query: { limit: 100 } } })), refetchInterval: REFRESH });
  const instances = useQuery({ queryKey: ['admin', 'instances'], queryFn: async () => must(await api.GET('/api/admin/instances')) });
  const [target, setTarget] = useState<Record<string, string>>({});
  const move = useMutation({
    mutationFn: async (v: { id: string; target: string }) => must(await api.POST('/api/admin/docs/{id}/move', { params: { path: { id: v.id } }, body: { target: v.target } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
  const live = instances.data?.filter((i) => i.live) ?? [];
  return (
    <div className="flex flex-col gap-2">
      {move.error ? <Banner tone="error">{messageFor(failureOf(move.error).code, failureOf(move.error).message)}</Banner> : null}
      <Table head={['Document', 'Held by', 'Epoch', 'Expires', 'Move to']} empty={!q.data?.length}>
        {q.data?.map((l) => (
          <tr key={l.docId}>
            <td className="px-3 py-2 font-mono">{short(l.docId)}</td>
            <td className="px-3 py-2 font-mono">{l.holder ?? '—'}</td>
            <td className="px-3 py-2">{l.epoch}</td>
            <td className="px-3 py-2">{at(l.expiresAt)}</td>
            <td className="px-3 py-2">
              {l.holder ? (
                <span className="flex gap-1">
                  <select aria-label={`Move ${short(l.docId)} to`} className="min-h-9 rounded border border-line bg-surface px-1" value={target[l.docId] ?? ''} onChange={(e) => setTarget((t) => ({ ...t, [l.docId]: e.target.value }))}>
                    <option value="">Choose copy…</option>
                    {live.filter((i) => i.id !== l.holder).map((i) => <option key={i.id} value={i.id}>{i.id}</option>)}
                  </select>
                  <Button className="min-h-9" disabled={!target[l.docId]} onClick={() => move.mutate({ id: l.docId, target: target[l.docId] ?? '' })}>Move</Button>
                </span>
              ) : '—'}
            </td>
          </tr>
        ))}
      </Table>
    </div>
  );
};

const Transitions = () => {
  const q = useQuery({ queryKey: ['admin', 'events'], queryFn: async () => must(await api.GET('/api/admin/lease-events', { params: { query: { limit: 100 } } })), refetchInterval: REFRESH });
  return (
    <Table head={['When', 'Document', 'From', 'To', 'Epoch', 'Why']} empty={!q.data?.length}>
      {q.data?.map((e, i) => <tr key={`${e.docId}-${e.epoch}-${i}`}><td className="px-3 py-2">{at(e.at)}</td><td className="px-3 py-2 font-mono">{short(e.docId)}</td><td className="px-3 py-2 font-mono">{e.fromHolder ?? '—'}</td><td className="px-3 py-2 font-mono">{e.toHolder ?? '—'}</td><td className="px-3 py-2">{e.epoch}</td><td className="px-3 py-2">{e.reason}</td></tr>)}
    </Table>
  );
};

const Rejected = () => {
  const q = useQuery({ queryKey: ['admin', 'rejected'], queryFn: async () => must(await api.GET('/api/admin/rejected-updates', { params: { query: { limit: 100 } } })), refetchInterval: REFRESH });
  return (
    <Table head={['When', 'Document', 'Author', 'Reason']} empty={!q.data?.length}>
      {q.data?.map((r) => <tr key={r.id}><td className="px-3 py-2">{at(r.at)}</td><td className="px-3 py-2 font-mono">{short(r.docId)}</td><td className="px-3 py-2 font-mono">{short(r.authorId)}</td><td className="px-3 py-2"><Badge tone="warn">{r.code}</Badge></td></tr>)}
    </Table>
  );
};

const FailedJobs = () => {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'jobs'], queryFn: async () => must(await api.GET('/api/admin/failed-jobs')), refetchInterval: REFRESH });
  const retry = useMutation({
    mutationFn: async (id: number) => must(await api.POST('/api/admin/failed-jobs/{id}/retry', { params: { path: { id } } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin', 'jobs'] }),
  });
  return (
    <Table head={['Job', 'Kind', 'Attempts', 'Last error', '']} empty={!q.data?.length}>
      {q.data?.map((j) => (
        <tr key={j.id}>
          <td className="px-3 py-2">{j.id}</td><td className="px-3 py-2">{j.kind}</td><td className="px-3 py-2">{j.attempts}</td>
          <td className="px-3 py-2 text-danger">{j.lastError ?? '—'}</td>
          <td className="px-3 py-2"><Button className="min-h-9" busy={retry.isPending} onClick={() => retry.mutate(j.id)}>Retry</Button></td>
        </tr>
      ))}
    </Table>
  );
};

const TABS = { leases: ['Documents', Leases], transitions: ['Ownership changes', Transitions], instances: ['Server copies', Instances], rejected: ['Rejected updates', Rejected], jobs: ['Failed jobs', FailedJobs] } as const;
export type AdminTab = keyof typeof TABS;
export const ADMIN_TABS = Object.keys(TABS) as AdminTab[];

export const AdminTables = ({ tab, onTab }: { tab: AdminTab; onTab: (t: AdminTab) => void }) => {
  const Active = TABS[tab][1];
  return (
    <div className="flex flex-col gap-3">
      <div role="tablist" aria-label="Admin sections" className="flex gap-1 overflow-x-auto">
        {ADMIN_TABS.map((t) => <Button key={t} role="tab" aria-selected={t === tab} variant={t === tab ? 'primary' : 'secondary'} onClick={() => onTab(t)}>{TABS[t][0]}</Button>)}
      </div>
      <Active />
      <Spinner label="Live: refreshes every few seconds" />
    </div>
  );
};
