import { Suspense } from 'react';
import { ResetPasswordPage } from '@/pages/reset-password';

export default function Route() {
  return (
    <Suspense>
      <ResetPasswordPage />
    </Suspense>
  );
}
