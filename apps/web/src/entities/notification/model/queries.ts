import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { listNotifications, markAllRead, markRead, unreadCount } from '../api/notification-api';

export const notificationKeys = { all: ['notifications'] as const, unread: ['notifications', 'unread'] as const };

export const useNotifications = () => useQuery({ queryKey: notificationKeys.all, queryFn: listNotifications });
export const useUnreadCount = () => useQuery({ queryKey: notificationKeys.unread, queryFn: unreadCount, refetchInterval: 30_000 });

export const useMarkRead = () => {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: notificationKeys.all });
  return { one: useMutation({ mutationFn: markRead, onSuccess: refresh }), all: useMutation({ mutationFn: markAllRead, onSuccess: refresh }) };
};
