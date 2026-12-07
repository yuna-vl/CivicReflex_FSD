import { apiRequest, apiRequestWithMeta } from './api';

// Notifications & Preferences
export const fetchNotifications = ({ page = 1, limit = 10, unreadOnly = false } = {}) =>
  apiRequestWithMeta('/notifications', {
    params: { page, limit, unreadOnly: unreadOnly ? 'true' : undefined }
  });

export const fetchUnreadCount = () => apiRequest('/notifications/unread-count');

export const markNotificationRead = (id) =>
  apiRequest(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' });

export const markAllNotificationsRead = () =>
  apiRequest('/notifications/read-all', { method: 'PATCH' });

export const fetchNotificationPreferences = () => apiRequest('/notifications/preferences');

export const updateNotificationPreferences = (payload) =>
  apiRequest('/notifications/preferences', { method: 'PATCH', body: payload });

// Duplicate Detection & Authority Merge
export const findDuplicateCandidates = (payload) =>
  apiRequest('/duplicates/candidates', { method: 'POST', body: payload });

export const fetchDuplicateDetails = (reportId) =>
  apiRequest(`/duplicates/reports/${encodeURIComponent(reportId)}`);

export const mergeDuplicateReports = (payload) =>
  apiRequest('/duplicates/merge', { method: 'POST', body: payload });

export const unmergeDuplicateReport = (payload) =>
  apiRequest('/duplicates/unmerge', { method: 'POST', body: payload });

export const fetchMergeHistory = ({ reportId, status, page = 1, limit = 20 } = {}) =>
  apiRequestWithMeta('/duplicates/history', {
    params: { reportId, status, page, limit }
  });

// Tickets (role-scoped on backend)
export const fetchScopedTickets = (params = {}) =>
  apiRequest('/tickets', { params });

// Admin Monitoring Telemetry (admin-only on backend)
export const fetchAdminSlaHealth = ({ page = 1, limit = 10 } = {}) =>
  apiRequest('/admin/sla-health', { params: { page, limit } });

export const fetchAdminDlqJobs = ({ page = 1, limit = 20, queue } = {}) =>
  apiRequest('/admin/queues/dlq', { params: { page, limit, queue } });

export const fetchAdminNotificationDelivery = ({ page = 1, limit = 20, status } = {}) =>
  apiRequest('/admin/notifications/delivery', { params: { page, limit, status } });

// Authority Production Analytics (MongoDB Aggregations)
export const fetchAuthorityOverviewAnalytics = (params = {}) =>
  apiRequest('/authority/analytics/overview', { params });

export const fetchAuthorityWardAnalytics = (params = {}) =>
  apiRequestWithMeta('/authority/analytics/wards', { params });

export const fetchAuthorityTrendAnalytics = (params = {}) =>
  apiRequest('/authority/analytics/trends', { params });

export const fetchAuthorityDepartmentAnalytics = (params = {}) =>
  apiRequestWithMeta('/authority/analytics/departments', { params });

export const fetchAuthorityBlindSpots = (params = {}) =>
  apiRequestWithMeta('/authority/analytics/blind-spots', { params });

// Citizen Report Flagging
export const flagReportConcern = (reportId, reason) =>
  apiRequest(`/reports/${encodeURIComponent(reportId)}/flag`, {
    method: 'POST',
    body: { reason }
  });
