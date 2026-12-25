import { api } from './api';

export const adminService = {
  getVerificationQueue: (params = '') => api.get(`/admin/verifications${params}`),
  getUserIdProof: (id) => api.get(`/admin/users/${id}/id-proof`),
  verifyAlumni: (id, status) => api.put(`/admin/users/${id}/verify`, { status }),
  getUsers: (params = '') => api.get(`/admin/users${params}`),
  toggleSuspend: (id) => api.put(`/admin/users/${id}/suspend`),
  getAnalytics:      ()             => api.get('/admin/analytics'),
  getAnalyticsCharts:()             => api.get('/admin/analytics/charts'),
  getGrowth:         (days = 30)    => api.get(`/admin/growth?days=${days}`),
  getReportedJobs:   (params = '')  => api.get(`/admin/reports/jobs${params}`),
  getReportedEvents: (params = '')  => api.get(`/admin/reports/events${params}`),
  getReportedForums: (params = '')  => api.get(`/admin/reports/forums${params}`),
  getReportedUsers:  (params = '')  => api.get(`/admin/reports/users${params}`),
  resolveReport:     (type, id, reportId, action) => api.post(`/admin/reports/${type}/${id}/${reportId}/resolve`, { action }),
  // College management
  getColleges: () => api.get('/colleges/admin'),
  getCollegeDetails: (id) => api.get(`/colleges/admin/${id}/details`),
  createCollege: (data) => api.post('/colleges/admin', data),
  updateCollege: (id, data) => api.put(`/colleges/admin/${id}`, data),
  renewCollegeSubscription: (id, data) => api.put(`/colleges/admin/${id}/renew`, data),
  // Sub-admin oversight & activity logs
  getSubAdmins: (params = '') => api.get(`/admin/sub-admins${params}`),
  getSubAdminActivity: (id, params = '') => api.get(`/admin/sub-admins/${id}/activity${params}`),
  toggleSubAdminSuspend: (id) => api.put(`/admin/sub-admins/${id}/toggle-suspend`),
  deleteSubAdmin: (id) => api.delete(`/admin/sub-admins/${id}`),
  getActivityLogs: (params = '') => api.get(`/admin/activity-logs${params}`),
  issueCollegeSubAdmin: (collegeId, data) => api.post(`/admin/colleges/${collegeId}/sub-admin`, data),
};
