'use client';

import { useState } from 'react';
import { useRestoreVersion } from '@/entities/version';
import { failureOf } from '@/shared/api';
import { messageFor } from '@/shared/lib';
import { Banner, Button } from '@/shared/ui';

/** Restoring writes a new edit on top of the history; nothing is rewritten. Needs edit rights (the server checks). */
export const RestoreButton = ({ pageId, versionId }: { pageId: string; versionId: string }) => {
  const restore = useRestoreVersion(pageId);
  const [confirm, setConfirm] = useState(false);
  if (!confirm) return <Button onClick={() => setConfirm(true)}>Restore this version</Button>;
  return (
    <span className="flex flex-col gap-2">
      {restore.error ? <Banner tone="error">{messageFor(failureOf(restore.error).code)}</Banner> : null}
      <span className="flex gap-2">
        <Button variant="primary" busy={restore.isPending} onClick={() => restore.mutate(versionId, { onSuccess: () => setConfirm(false) })}>Yes, restore</Button>
        <Button onClick={() => setConfirm(false)}>Cancel</Button>
      </span>
    </span>
  );
};
