import { Suspense } from 'react';
import { AdminPage } from '@/pages/admin';

export default function Route() {
  return (
    <Suspense>
      <AdminPage />
    </Suspense>
  );
}
