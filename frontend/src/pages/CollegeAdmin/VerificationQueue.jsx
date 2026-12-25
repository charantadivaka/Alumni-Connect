import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { collegeAdminService } from '../../services/collegeAdminService';
import { useDebounce } from '../../hooks/useDebounce';
import '../../styles/Admin/VerificationQueue.css';
import '../../styles/CollegeAdmin/CollegeAdmin.css';

const dataUriToBlobUrl = (uri) => {
  if (!uri || !uri.startsWith('data:')) return null;
  try {
    const [header, b64] = uri.split(',');
    const mimeMatch = /data:([^;]+)/.exec(header);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return null;
  }
};

const CollegeVerificationQueue = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialRole = ['student', 'alumni', 'all'].includes(searchParams.get('role'))
    ? searchParams.get('role')
    : 'all';

  const [roleFilter, setRoleFilter] = useState(initialRole);
  const [statusFilter, setStatusFilter] = useState('Pending');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);

  const [queue, setQueue] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [selectedUser, setSelectedUser] = useState(null);
  const [selectedIdProof, setSelectedIdProof] = useState('');
  const [loadingIdProof, setLoadingIdProof] = useState(false);
  const [reviewNote, setReviewNote] = useState('');
  const [submittingId, setSubmittingId] = useState(null);
  const activeReviewRef = useRef(null);

  const fetchQueue = useCallback(async (targetPage = page) => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({
        role: roleFilter,
        status: statusFilter,
        page: String(targetPage),
        limit: '25',
      });
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      const res = await collegeAdminService.getVerificationQueue(`?${params.toString()}`);
      setQueue(res?.queue || []);
      setTotal(res?.total || 0);
      setTotalPages(Math.max(1, res?.totalPages || 1));
    } catch (err) {
      setError(err.message || 'Failed to load verification queue.');
    } finally {
      setLoading(false);
    }
  }, [roleFilter, statusFilter, debouncedSearch, page]);

  useEffect(() => {
    fetchQueue(page);
  }, [fetchQueue, page]);

  useEffect(() => {
    if (!selectedUser) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        activeReviewRef.current = null;
        setSelectedUser(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedUser]);

  const idProofBlobUrl = useMemo(() => {
    if (!selectedIdProof || !selectedIdProof.startsWith('data:')) return null;
    if (selectedIdProof.startsWith('data:image/')) return null;
    return dataUriToBlobUrl(selectedIdProof);
  }, [selectedIdProof]);

  useEffect(() => {
    return () => {
      if (idProofBlobUrl) URL.revokeObjectURL(idProofBlobUrl);
    };
  }, [idProofBlobUrl]);

  const handleRoleChange = (nextRole) => {
    setRoleFilter(nextRole);
    setPage(1);
    const nextParams = new URLSearchParams(searchParams);
    if (nextRole === 'all') nextParams.delete('role');
    else nextParams.set('role', nextRole);
    setSearchParams(nextParams, { replace: true });
  };

  const openReviewModal = async (member) => {
    activeReviewRef.current = member._id;
    setSelectedUser(member);
    setSelectedIdProof('');
    setReviewNote('');
    try {
      setLoadingIdProof(true);
      const res = await collegeAdminService.getUserIdProof(member._id);
      if (activeReviewRef.current === member._id) {
        setSelectedIdProof(res?.idProof || '');
      }
    } catch {
      if (activeReviewRef.current === member._id) setSelectedIdProof('');
    } finally {
      if (activeReviewRef.current === member._id) setLoadingIdProof(false);
    }
  };

  const handleVerify = async (member, status, note = '') => {
    try {
      setSubmittingId(member._id);
      setError('');
      setFeedback('');
      await collegeAdminService.verifyMember(member._id, status, note);
      setFeedback(`${member.name} (${member.role}) marked as ${status}.`);
      setSelectedUser(null);
      activeReviewRef.current = null;
      await fetchQueue(page);
    } catch (err) {
      setError(err.message || 'Failed to update verification status.');
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>Verification Queue</h1>
          <p className="text-muted">Review and verify students and alumni registered under your college</p>
        </div>

        {error && <div className="feedback-banner feedback-banner--error">{error}</div>}
        {feedback && <div className="feedback-banner feedback-banner--success">{feedback}</div>}

        <div className="ca-filter-bar">
          <div className="ca-tabs" role="tablist" aria-label="Filter by role">
            {[
              { value: 'all', label: 'All' },
              { value: 'student', label: 'Students' },
              { value: 'alumni', label: 'Alumni' },
            ].map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={roleFilter === tab.value}
                className={`ca-tab ${roleFilter === tab.value ? 'ca-tab--active' : ''}`}
                onClick={() => handleRoleChange(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            className="form-input"
            style={{ width: 'auto', minWidth: 140 }}
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            aria-label="Filter by verification status"
          >
            <option value="Pending">Pending</option>
            <option value="Verified">Verified</option>
            <option value="Rejected">Rejected</option>
          </select>

          <input
            type="text"
            className="form-input"
            placeholder="Search name, email, or roll number..."
            style={{ maxWidth: 300, flex: '1 1 220px' }}
            value={searchInput}
            onChange={(e) => { setSearchInput(e.target.value); setPage(1); }}
          />
        </div>

        {loading ? (
          <div className="loading-state"><span className="spinner" /> Loading...</div>
        ) : queue.length === 0 ? (
          <div className="card verification-empty">
            <span className="verification-empty-icon">✅</span>
            <h3>Nothing Here Right Now</h3>
            <p className="text-muted">No {statusFilter.toLowerCase()} registrations match your filters.</p>
          </div>
        ) : (
          <div className="verification-list">
            {queue.map((member) => (
              <div key={member._id} className="card verification-card">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <h3 className="verification-name" style={{ margin: 0 }}>{member.name}</h3>
                    <span className="badge badge-primary" style={{ textTransform: 'capitalize' }}>{member.role}</span>
                    {member.isSuspended && <span className="badge badge-danger">Suspended</span>}
                  </div>
                  <p className="text-muted verification-meta">
                    {member.email} • Roll: <strong>{member.collegeRollNumber || 'N/A'}</strong>
                    {member.department ? ` • ${member.department}` : ''}
                    {member.role === 'alumni' && member.graduationYear ? ` • Class of ${member.graduationYear}` : ''}
                    {member.role === 'student' && member.currentYear ? ` • Year ${member.currentYear}` : ''}
                  </p>
                  {member.role === 'alumni' && (member.company || member.designation) && (
                    <p className="text-sm" style={{ margin: 0 }}>
                      <strong>Work:</strong> {[member.designation, member.company].filter(Boolean).join(' @ ')}
                    </p>
                  )}
                </div>
                <div className="table-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => openReviewModal(member)}
                  >
                    Review
                  </button>
                  {statusFilter !== 'Verified' && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={submittingId === member._id}
                      onClick={() => handleVerify(member, 'Verified')}
                    >
                      Approve
                    </button>
                  )}
                  {statusFilter !== 'Rejected' && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ color: 'var(--clr-danger)' }}
                      disabled={submittingId === member._id}
                      onClick={() => handleVerify(member, 'Rejected')}
                    >
                      Reject
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && total > 0 && (
          <div className="ca-pagination">
            <span className="text-muted" style={{ fontSize: '0.85rem' }}>
              Page {page} of {totalPages} ({total} total)
            </span>
            {totalPages > 1 && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  ← Previous
                </button>
                <button className="btn btn-outline btn-sm" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                  Next →
                </button>
              </div>
            )}
          </div>
        )}

        {selectedUser && (
          <div
            className="modal-overlay-custom"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ca-review-title"
            onClick={() => { activeReviewRef.current = null; setSelectedUser(null); }}
          >
            <div className="card college-form-card" onClick={(e) => e.stopPropagation()}>
              <div className="college-form-header">
                <h2 id="ca-review-title" className="college-form-title">
                  Review {selectedUser.role === 'student' ? 'Student' : 'Alumni'}
                </h2>
                <button
                  type="button"
                  className="college-form-close"
                  aria-label="Close review modal"
                  onClick={() => { activeReviewRef.current = null; setSelectedUser(null); }}
                >
                  ×
                </button>
              </div>
              <div className="form-group">
                <p><strong>Name:</strong> {selectedUser.name}</p>
                <p><strong>Email:</strong> {selectedUser.email}</p>
                <p><strong>Role:</strong> {selectedUser.role}</p>
                <p><strong>Roll Number:</strong> {selectedUser.collegeRollNumber || 'N/A'}</p>
                <p><strong>Department:</strong> {selectedUser.department || 'N/A'}</p>
                {selectedUser.role === 'student' ? (
                  <p><strong>Current Year:</strong> {selectedUser.currentYear || 'N/A'}</p>
                ) : (
                  <>
                    <p><strong>Graduation Year:</strong> {selectedUser.graduationYear || 'N/A'}</p>
                    <p><strong>Company:</strong> {selectedUser.company || 'N/A'}</p>
                    <p><strong>Designation:</strong> {selectedUser.designation || 'N/A'}</p>
                  </>
                )}
                <p><strong>Registered:</strong> {new Date(selectedUser.createdAt).toLocaleDateString()}</p>

                {loadingIdProof ? (
                  <p className="text-muted">Loading ID document...</p>
                ) : selectedIdProof ? (
                  <div style={{ marginTop: 10 }}>
                    <p>
                      <strong>ID Proof: </strong>
                      {selectedIdProof.startsWith('data:image/') ? (
                        <a href={selectedIdProof} download={`${selectedUser.name || 'member'}-id-proof`} className="verification-id-link">
                          📄 Download Image
                        </a>
                      ) : idProofBlobUrl ? (
                        <a href={idProofBlobUrl} target="_blank" rel="noreferrer" className="verification-id-link">
                          📄 Open Document in New Tab
                        </a>
                      ) : (
                        <a href={selectedIdProof} target="_blank" rel="noreferrer" className="verification-id-link">
                          📄 View Document
                        </a>
                      )}
                    </p>
                    {selectedIdProof.startsWith('data:image/') ? (
                      <img
                        src={selectedIdProof}
                        alt={`${selectedUser.name} ID Proof`}
                        style={{ maxWidth: '100%', maxHeight: 240, borderRadius: 'var(--r-sm)', marginTop: 8, border: '1px solid var(--clr-border)' }}
                      />
                    ) : idProofBlobUrl ? (
                      <iframe
                        title={`${selectedUser.name} ID Document`}
                        src={idProofBlobUrl}
                        style={{ width: '100%', height: 260, borderRadius: 'var(--r-sm)', marginTop: 8, border: '1px solid var(--clr-border)' }}
                      />
                    ) : null}
                  </div>
                ) : (
                  <p className="text-muted"><strong>ID Proof:</strong> Not uploaded</p>
                )}
              </div>

              <div className="form-group">
                <label htmlFor="review-note" className="form-label">Note / Reason (optional)</label>
                <input
                  id="review-note"
                  type="text"
                  className="form-input"
                  maxLength={500}
                  placeholder="e.g. Roll number matched university records"
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                />
              </div>

              <div className="form-actions" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={submittingId === selectedUser._id}
                  onClick={() => handleVerify(selectedUser, 'Verified', reviewNote)}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ color: 'var(--clr-danger)' }}
                  disabled={submittingId === selectedUser._id}
                  onClick={() => handleVerify(selectedUser, 'Rejected', reviewNote)}
                >
                  Reject
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

export default CollegeVerificationQueue;
