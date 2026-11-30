'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useState, type ReactNode } from 'react';
import { logout, useSession } from '@/entities/user';
import { SearchBox } from '@/features/search';
import { Button } from '@/shared/ui';
import { NotificationBell } from './notification-bell';
import { RequireAuth } from './require-auth';

/** Header + sidebar + content. On a phone the sidebar is a drawer opened from the header. */
export const AppShell = ({ sidebar, children }: { sidebar?: ReactNode; children: ReactNode }) => {
  const router = useRouter();
  const session = useSession();
  const [drawer, setDrawer] = useState(false);
  return (
    <Suspense>
      <RequireAuth>
        <div className="flex min-h-dvh flex-col">
          <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-line bg-surface px-2 py-2 sm:px-4">
            {sidebar ? <Button variant="ghost" className="md:hidden" aria-label="Pages" aria-expanded={drawer} onClick={() => setDrawer((d) => !d)}>☰</Button> : null}
            <Link href="/" className="px-1 font-semibold">Docs</Link>
            <Suspense><SearchBox /></Suspense>
            <NotificationBell />
            {session.status === 'authenticated' && session.user.isServiceAdmin ? <Link href="/admin" className="hidden px-2 text-sm underline sm:block">Admin</Link> : null}
            <Button variant="ghost" onClick={() => void logout().then(() => router.replace('/login'))}>Sign out</Button>
          </header>
          <div className="relative flex flex-1">
            {sidebar ? (
              <aside className={`${drawer ? 'block' : 'hidden'} absolute inset-y-0 left-0 z-10 w-72 max-w-[85vw] overflow-y-auto border-r border-line bg-surface p-3 md:static md:block md:w-72 md:shrink-0`} onClick={(e) => (e.target as HTMLElement).closest('a') && setDrawer(false)}>
                {sidebar}
              </aside>
            ) : null}
            <main className="min-w-0 flex-1 p-3 sm:p-6">{children}</main>
          </div>
        </div>
      </RequireAuth>
    </Suspense>
  );
};
