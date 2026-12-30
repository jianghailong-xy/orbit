import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { UserFeedbackAnswerBody, UserFeedbackDetail, UserFeedbackList, UserFeedbackSessionReport, UserFeedbackStatus } from '@orbit/shared';
import { api } from '../../api';

// Admin → User feedback (docs/mocks/guide-in-ask board 09): the reports people sent from the assistant, and an
// administrator's answers to them.

export const USER_FEEDBACK_KEY = ['admin', 'user-feedback'] as const;

/** GET /api/admin/user-feedback: the reports in one status, or all, a page at a time. */
export const userFeedbackListQuery = (status: UserFeedbackStatus | null) =>
  infiniteQueryOptions({
    queryKey: [...USER_FEEDBACK_KEY, 'list', status] as const,
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ ...(status ? { status } : {}), ...(pageParam ? { after: pageParam } : {}) }).toString();
      return api<UserFeedbackList>(`/admin/user-feedback${query ? `?${query}` : ''}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });

/** GET /api/admin/user-feedback/:id. */
export const userFeedbackQuery = (id: string) =>
  queryOptions({
    queryKey: [...USER_FEEDBACK_KEY, 'one', id] as const,
    queryFn: () => api<UserFeedbackDetail>(`/admin/user-feedback/${encodeURIComponent(id)}`),
    // Where its sessions stand.
    meta: { entities: ['session'] },
  });

/** PATCH /api/admin/user-feedback/:id: the status and the note the sender reads. */
export const answerUserFeedback = (id: string, body: UserFeedbackAnswerBody) =>
  api<UserFeedbackDetail>(`/admin/user-feedback/${encodeURIComponent(id)}`, { method: 'PATCH', body });

/** GET /api/admin/user-feedback/of-session/:sessionId: the report a session was started from. */
export const sessionFeedbackQuery = (sessionId: string) =>
  queryOptions({
    queryKey: [...USER_FEEDBACK_KEY, 'of-session', sessionId] as const,
    queryFn: () => api<UserFeedbackSessionReport>(`/admin/user-feedback/of-session/${encodeURIComponent(sessionId)}`),
  });

/** PUT /api/admin/user-feedback/:id/sessions/:sessionId: a session of the administrator's own, started from the report. */
export const addUserFeedbackSession = (id: string, sessionId: string) =>
  api<void>(`/admin/user-feedback/${encodeURIComponent(id)}/sessions/${encodeURIComponent(sessionId)}`, { method: 'PUT' });
