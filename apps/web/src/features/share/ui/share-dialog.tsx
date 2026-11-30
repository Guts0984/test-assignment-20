'use client';

import { useState } from 'react';
import { usePublicLink, useRemoveShare, useSetShare, useShares, useUpdatePage, type PageInfo } from '@/entities/page';
import { useMembers } from '@/entities/team';
import { failureOf } from '@/shared/api';
import { messageFor, ROLE_NAME } from '@/shared/lib';
import { Banner, Button, Dialog } from '@/shared/ui';

type Role = 'viewer' | 'commenter' | 'editor';
const ROLES: readonly Role[] = ['viewer', 'commenter', 'editor'];

export const ShareDialog = ({ page, open, onClose }: { page: PageInfo; open: boolean; onClose: () => void }) => {
  const owner = page.role === 'owner';
  const shares = useShares(page.id, open && owner);
  const members = useMembers(open && owner ? page.teamId : undefined);
  const set = useSetShare(page.id);
  const remove = useRemoveShare(page.id);
  const update = useUpdatePage(page.id);
  const link = usePublicLink(page.id);
  const [target, setTarget] = useState('');
  const [role, setRole] = useState<Role>('editor');
  const [publicUrl, setPublicUrl] = useState<string>();
  const failure = set.error ?? remove.error ?? update.error ?? link.create.error ?? link.revoke.error;
  const shared = new Set(shares.data?.map((s) => s.userId));
  const candidates = members.data?.filter((m) => m.userId !== page.ownerId && !shared.has(m.userId)) ?? [];

  return (
    <Dialog open={open} title="Share" onClose={onClose}>
      {!owner ? <p className="text-sm text-muted">Only the owner of this page can change who has access.</p> : null}
      {failure ? <Banner tone="error">{messageFor(failureOf(failure).code)}</Banner> : null}
      {owner ? (
        <>
          <ul className="divide-y divide-line rounded-md border border-line" aria-label="People with access">
            {shares.data?.map((s) => (
              <li key={s.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span>{s.name} <span className="text-muted">{s.email}</span></span>
                <span className="flex items-center gap-2">
                  <select aria-label={`Role of ${s.name}`} className="min-h-9 rounded border border-line bg-surface px-1" value={s.role} onChange={(e) => set.mutate({ userId: s.userId, role: e.target.value as Role })}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}
                  </select>
                  <Button variant="danger" className="min-h-9" onClick={() => remove.mutate(s.userId)}>Remove</Button>
                </span>
              </li>
            ))}
            {shares.data?.length === 0 ? <li className="px-3 py-2 text-sm text-muted">Only you can open this page.</li> : null}
          </ul>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (target) set.mutate({ userId: target, role }, { onSuccess: () => setTarget('') });
            }}
          >
            <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm font-medium">
              Add a teammate
              <select className="min-h-10 rounded-md border border-line bg-surface px-2 text-base" value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">Choose…</option>
                {candidates.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm font-medium">
              Role
              <select className="min-h-10 rounded-md border border-line bg-surface px-2 text-base" value={role} onChange={(e) => setRole(e.target.value as Role)}>
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}
              </select>
            </label>
            <Button type="submit" variant="primary" disabled={!target} busy={set.isPending}>Share</Button>
          </form>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-5" checked={page.directEditBanned} onChange={(e) => update.mutate({ directEditBanned: e.target.checked })} />
            Editors can only suggest (direct editing is off)
          </label>
          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <strong className="text-sm">Public link (read-only, this page only)</strong>
            {publicUrl ? <input readOnly aria-label="Public link" className="min-h-10 rounded-md border border-line bg-surface px-2 text-sm" value={publicUrl} onFocus={(e) => e.currentTarget.select()} /> : null}
            <div className="flex gap-2">
              <Button onClick={() => link.create.mutate(undefined, { onSuccess: (r) => setPublicUrl(`${window.location.origin}/public/${r.token}`) })}>Create link</Button>
              <Button variant="danger" onClick={() => link.revoke.mutate(undefined, { onSuccess: () => setPublicUrl(undefined) })}>Turn off link</Button>
            </div>
          </div>
        </>
      ) : null}
    </Dialog>
  );
};
