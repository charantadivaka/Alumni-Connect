import { api } from './api';

export const collegeAdminService = {
  getDashboard:         ()                 => api.get('/college-admin/dashboard'),
  getVerificationQueue: (params = '')      => api.get(`/college-admin/verifications${params}`),
  getUsers:             (params = '')      => api.get(`/college-admin/users${params}`),
  getUserIdProof:       (id)               => api.get(`/college-admin/users/${id}/id-proof`),
  verifyMember:         (id, status, note) => api.put(`/college-admin/users/${id}/verify`, { status, ...(note ? { note } : {}) }),
  toggleSuspendMember:  (id, note)         => api.put(`/college-admin/users/${id}/suspend`, note ? { note } : {}),
  getMyActivity:        (params = '')      => api.get(`/college-admin/activity${params}`),
};
