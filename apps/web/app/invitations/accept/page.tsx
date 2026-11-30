import { Suspense } from 'react';
import { AcceptInvitationPage } from '@/pages/accept-invitation';

export default function Route() {
  return (
    <Suspense>
      <AcceptInvitationPage />
    </Suspense>
  );
}
