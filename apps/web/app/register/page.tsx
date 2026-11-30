import { Suspense } from 'react';
import { RegisterPage } from '@/pages/register';

export default function Route() {
  return (
    <Suspense>
      <RegisterPage />
    </Suspense>
  );
}
