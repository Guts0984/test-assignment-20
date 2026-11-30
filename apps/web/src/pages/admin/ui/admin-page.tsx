'use client';

import { useUrlParams } from '@/shared/lib';

import { useRouter } from 'next/navigation';
import { useCurrentUser } from '@/entities/user';
import { Banner } from '@/shared/ui';
import { ADMIN_TABS, AdminTables, type AdminTab } from '@/widgets/admin-tables';
import { AppShell } from '@/widgets/app-shell';

export const AdminPage = () => {
  const user = useCurrentUser();
  const router = useRouter();
  const params = useUrlParams();
  const raw = params.get('tab');
  const tab: AdminTab = ADMIN_TABS.find((t) => t === raw) ?? 'leases';
  return (
    <AppShell>
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <h1 className="text-2xl font-semibold">Service administration</h1>
        {user && !user.isServiceAdmin ? <Banner tone="error">This page is for service administrators.</Banner> : <AdminTables tab={tab} onTab={(t) => router.replace(`/admin?tab=${t}`)} />}
      </div>
    </AppShell>
  );
};
