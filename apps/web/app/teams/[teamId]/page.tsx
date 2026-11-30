import { TeamPage } from '@/pages/team';

export default async function Route({ params }: { params: Promise<{ teamId: string }> }) {
  return <TeamPage teamId={(await params).teamId} />;
}
