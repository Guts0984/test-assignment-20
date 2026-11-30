import { Suspense } from 'react';
import { VerifyEmailPage } from '@/pages/verify-email';

export default function Page() {
  return (
    <Suspense>
      <VerifyEmailPage />
    </Suspense>
  );
}
