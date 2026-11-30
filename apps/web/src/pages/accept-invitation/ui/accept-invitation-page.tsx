'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useAcceptInvitation } from '@/entities/team';
import { failureOf } from '@/shared/api';
import { messageFor, useUrlParams } from '@/shared/lib';
import { AuthCard, Banner, Button } from '@/shared/ui';
import { AppShell } from '@/widgets/app-shell';

export const AcceptInvitationPage = () => {
  const token = useUrlParams().get('token');
  const router = useRouter();
  const accept = useAcceptInvitation();
  const [done, setDone] = useState(false);
  return (
    <AppShell>
      <AuthCard title="Join a team">
        {!token ? <Banner tone="error">This invitation link is incomplete.</Banner> : null}
        {accept.error ? <Banner tone="error">{messageFor(failureOf(accept.error).code)}</Banner> : null}
        {done ? <Banner tone="ok">You joined the team.</Banner> : null}
        <Button variant="primary" disabled={!token || done} busy={accept.isPending} onClick={() => token && accept.mutate(token, { onSuccess: () => { setDone(true); router.replace('/'); } })}>Accept invitation</Button>
      </AuthCard>
    </AppShell>
  );
};
