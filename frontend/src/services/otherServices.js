import { api } from './api';

const buildQuery = (params) => {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '' && v !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return q ? `?${q}` : '';
};

export const resumeService = {
  getUploadSignature: () => api.get('/resumes/upload-signature'),
  upload:     (data)  => api.post('/resumes', data),
  getMy:      ()      => api.get('/resumes/my'),
  getById:    (id)    => api.get(`/resumes/${id}`),
  setDefault: (id)    => api.put(`/resumes/${id}/default`),
  remove:     (id)    => api.delete(`/resumes/${id}`),
};

export const referralService = {
  request:    (data)        => api.post('/referrals', data),
  getMy:      ()            => api.get('/referrals/my'),
  respond:    (id, data)    => api.put(`/referrals/${id}/respond`, data),
};

export const bookmarkService = {
  getAll:   (model, signal) => api.get(model ? `/bookmarks?model=${model}` : '/bookmarks', signal),
  toggle:   (data)         => api.post('/bookmarks', data),
};

export const connectionService = {
  request:     (userId)       => api.post(`/connections/request/${userId}`),
  getMy:       ()             => api.get('/connections/my'),
  getStudents: (filters = {}) => api.get(`/connections/students${buildQuery(filters)}`),
  respond:     (id, data)     => api.put(`/connections/respond/${id}`, data),
  remove:      (id)           => api.delete(`/connections/${id}`),
};
