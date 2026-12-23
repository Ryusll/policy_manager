import type { QueryClient } from '@tanstack/react-query';
import client from './client';

/** 벨의 목록과 안 읽은 수 — 읽음 처리, 그리고 알림이 생기는 동작(후보가 생기는 연결 확정·후보 만들기 등) 뒤에 함께 다시 읽는다 */
export const NOTIFICATIONS_KEY = ['notifications'] as const;
export const NOTIFICATIONS_UNREAD_KEY = ['notifications-unread'] as const;

export function invalidateNotifications(qc: QueryClient) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
    qc.invalidateQueries({ queryKey: NOTIFICATIONS_UNREAD_KEY }),
  ]);
}

export type UserNotification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  policyId: string | null;
  articleId: string | null;
  versionId: string | null;
  /** 규정이 아닌 화면으로 가는 알림의 이동 경로(예: 법령 개정 후보 → 법령 화면) */
  link: string | null;
  readAt: string | null;
  createdAt: string;
};

export const notificationsApi = {
  list: (limit = 40) =>
    client.get<UserNotification[]>('/notifications', { params: { limit } }).then((r) => r.data),
  unreadCount: () =>
    client.get<{ count: number }>('/notifications/unread-count').then((r) => r.data),
  markRead: (id: string) => client.patch(`/notifications/${id}/read`).then((r) => r.data),
  markAllRead: () => client.post('/notifications/read-all').then((r) => r.data),
};
