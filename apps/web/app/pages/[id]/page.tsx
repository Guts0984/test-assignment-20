import { Suspense } from 'react';
import { DocumentPage } from '@/pages/document';

export default async function Route({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense>
      <DocumentPage pageId={(await params).id} />
    </Suspense>
  );
}
