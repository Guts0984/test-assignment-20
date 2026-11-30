'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EVENTS } from '@docs/shared/protocol/events';
import { notificationKeys, useMarkRead, useNotifications, useUnreadCount, type NotificationInfo } from '@/entities/notification';
import { useSocket } from '@/shared/socket';
import { Button, Empty } from '@/shared/ui';

const KIND: Record<NotificationInfo['kind'], string> = { mention: 'mentioned you in', reply: 'replied in', suggestion_decided: 'decided your suggestion in' };

export const NotificationBell = () => {
  const qc = useQueryClient();
  const socket = useSocket();
  const unread = useUnreadCount();
  const [open, setOpen] = useState(false);
  const list = useNotifications();
  const mark = useMarkRead();
  // a new notification arrives over the shared socket, so the badge updates at once
  useEffect(() => socket.on(EVENTS.notification, () => void qc.invalidateQueries({ queryKey: notificationKeys.all })), [socket, qc]);
  const count = unread.data ?? 0;
  return (
    <div className="relative">
      <Button variant="ghost" aria-label={`Notifications${count ? `, ${count} unread` : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        🔔{count > 0 ? <span data-testid="unread-count" className="rounded-full bg-brand px-1.5 text-xs text-brand-ink">{count}</span> : null}
      </Button>
      {open ? (
        <div className="absolute right-0 z-30 mt-1 flex max-h-[70dvh] w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-1 overflow-y-auto rounded-lg border border-line bg-surface p-2 shadow-lg">
          <div className="flex items-center justify-between px-1">
            <strong className="text-sm">Notifications</strong>
            <Button variant="ghost" className="min-h-8" onClick={() => mark.all.mutate()} disabled={count === 0}>Mark all read</Button>
          </div>
          {list.data?.length ? (
            <ul>
              {list.data.map((n) => (
                <li key={n.id}>
                  <Link href={`/pages/${n.docId}`} onClick={() => { setOpen(false); if (!n.read) mark.one.mutate(n.id); }} className={`block rounded px-2 py-2 text-sm hover:bg-canvas ${n.read ? 'text-muted' : 'font-medium'}`}>
                    Someone {KIND[n.kind]} “{n.docTitle}”
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Nothing yet.</Empty>
          )}
        </div>
      ) : null}
    </div>
  );
};
