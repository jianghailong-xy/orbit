import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { UserFeedbackDetail, UserFeedbackList, UserFeedbackSessionReport, UserFeedbackStatus, UserFeedbackUpdateBody } from '@orbit/shared';
import { api } from '../../api';

// Admin → User feedback (docs/mocks/guide-in-ask board 09): the reports people sent from the assistant, and what
// the administrators tell their senders (board 11).

export const USER_FEEDBACK_KEY = ['admin', 'user-feedback'] as const;

/** GET /api/admin/user-feedback: the reports in one status, a page at a time. */
export const userFeedbackListQuery = (status: UserFeedbackStatus) =>
  infiniteQueryOptions({
    queryKey: [...USER_FEEDBACK_KEY, 'list', status] as const,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ status, ...(pageParam ? { after: pageParam } : {}) }).toString();
      return api<UserFeedbackList>(`/admin/user-feedback?${query}`);
    },
    // A reply of a sender's, or an administrator reading one.
    meta: { entities: ['feedback'] },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });

/** GET /api/admin/user-feedback/:id. */
export const userFeedbackQuery = (id: string) =>
  queryOptions({
    queryKey: [...USER_FEEDBACK_KEY, 'one', id] as const,
    queryFn: () => api<UserFeedbackDetail>(`/admin/user-feedback/${encodeURIComponent(id)}`),
    // Where its sessions stand, and an agent's update or the sender reading one.
    meta: { entities: ['session', 'feedback'] },
  });

/** POST /api/admin/user-feedback/:id/updates: a note, a change of status, or both, for the sender. */
export const addUserFeedbackUpdate = (id: string, body: UserFeedbackUpdateBody) =>
  api<UserFeedbackDetail>(`/admin/user-feedback/${encodeURIComponent(id)}/updates`, { method: 'POST', body });

/** POST /api/admin/user-feedback/:id/updates/:updateId/read: the sender's replies up to this one are new to no administrator. */
export const readFeedbackReplies = (id: string, updateId: string) =>
  api<void>(`/admin/user-feedback/${encodeURIComponent(id)}/updates/${encodeURIComponent(updateId)}/read`, { method: 'POST' });

/** DELETE /api/admin/user-feedback/:id/updates/:updateId: takes it off the sender's card. */
export const deleteUserFeedbackUpdate = (id: string, updateId: string) =>
  api<UserFeedbackDetail>(`/admin/user-feedback/${encodeURIComponent(id)}/updates/${encodeURIComponent(updateId)}`, { method: 'DELETE' });

/** GET /api/admin/user-feedback/of-session/:sessionId: the report a session was started from. */
export const sessionFeedbackQuery = (sessionId: string) =>
  queryOptions({
    queryKey: [...USER_FEEDBACK_KEY, 'of-session', sessionId] as const,
    queryFn: () => api<UserFeedbackSessionReport>(`/admin/user-feedback/of-session/${encodeURIComponent(sessionId)}`),
  });

/** PUT /api/admin/user-feedback/:id/sessions/:sessionId: a session of the administrator's own, started from the report. */
export const addUserFeedbackSession = (id: string, sessionId: string) =>
  api<void>(`/admin/user-feedback/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`, { method: 'PUT' });
