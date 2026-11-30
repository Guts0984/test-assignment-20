import { api, must, type components } from '@/shared/api';

export type NotificationInfo = components['schemas']['NotificationDto'];

export const listNotifications = async (): Promise<NotificationInfo[]> => must(await api.GET('/api/notifications', { params: { query: { limit: 50 } } }));
export const unreadCount = async (): Promise<number> => must(await api.GET('/api/notifications/unread-count')).count;
export const markRead = async (id: string): Promise<void> => void must(await api.POST('/api/notifications/{id}/read', { params: { path: { id } } }));
export const markAllRead = async (): Promise<void> => void must(await api.POST('/api/notifications/read-all'));
