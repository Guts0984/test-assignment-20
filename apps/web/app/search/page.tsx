import { Suspense } from 'react';
import { SearchPage } from '@/pages/search';

export default function Route() {
  return (
    <Suspense>
      <SearchPage />
    </Suspense>
  );
}
