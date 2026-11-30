import { PublicPage } from '@/pages/public-page';

export default async function Route({ params }: { params: Promise<{ token: string }> }) {
  return <PublicPage token={(await params).token} />;
}
