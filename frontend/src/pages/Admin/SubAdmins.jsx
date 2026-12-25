import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { adminService } from '../../services/adminService';
import { useDebounce } from '../../hooks/useDebounce';
import '../../styles/CollegeAdmin/CollegeAdmin.css';
import '../../styles/Admin/SubAdmins.css';

const SubAdmins = () => {
  const [subAdmins, setSubAdmins] = useState([]);
  const [colleges, setColleges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [collegeFilter, setCollegeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const [busyId, setBusyId] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const [showIssueModal, setShowIssueModal] = useState(false);
  const [issueForm, setIssueForm] = useState({ collegeId: '', email: '', name: '' });
  const [issuing, setIssuing] = useState(false);

  const fetchColleges = useCallback(async () => {
    try {
      const list = await adminService.getColleges();
      setColleges(Array.isArray(list) ? list : []);
    } catch {
      setColleges([]);
    }
  }, []);

  const fetchSubAdmins = useCallback(async (targetPage = page) => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(targetPage), limit: '25' });
      if (collegeFilter) params.set('college', collegeFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await adminService.getSubAdmins(`?${params.toString()}`);
      setSubAdmins(res?.subAdmins || []);
      setTotal(res?.total || 0);
      setTotalPages(Math.max(1, res?.totalPages || 1));
    } catch (err) {
      setError(err.message || 'Failed to load sub-admins.');
    } finally {
      setLoading(false);
    }
  }, [collegeFilter, statusFilter, debouncedSearch, page]);

  useEffect(() => {
    fetchColleges();
  }, [fetchColleges]);

  useEffect(() => {
    fetchSubAdmins(page);
  }, [fetchSubAdmins, page]);

  useEffect(() => {
    if (!deleteTarget && !showIssueModal) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setDeleteTarget(null);
        setShowIssueModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleteTarget, showIssueModal]);

  const handleToggleSuspend = async (subAdmin) => {
    try {
      setBusyId(subAdmin._id);
      setError('');
      setFeedback('');
      await adminService.toggleSubAdminSuspend(subAdmin._id);
      setFeedback(`${subAdmin.name} has been ${subAdmin.isSuspended ? 'reactivated' : 'suspended'}.`);
      await fetchSubAdmins(page);
    } catch (err) {
      setError(err.message || 'Failed to update sub-admin status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setDeleting(true);
      setError('');
      setFeedback('');
      const res = await adminService.deleteSubAdmin(deleteTarget._id);
      setFeedback(`Deleted sub-admin ${res?.email || deleteTarget.email}. Historical audit logs remain preserved.`);
      setDeleteTarget(null);
      await fetchSubAdmins(page);
    } catch (err) {
      setError(err.message || 'Failed to delete sub-admin.');
    } finally {
      setDeleting(false);
    }
  };

  const handleIssueSubmit = async (e) => {
    e.preventDefault();
    try {
      setIssuing(true);
      setError('');
      setFeedback('');
      const res = await adminService.issueCollegeSubAdmin(issueForm.collegeId, {
        email: issueForm.email.trim(),
        ...(issueForm.name.trim() ? { name: issueForm.name.trim() } : {}),
      });
      setFeedback(`Issued new sub-admin for College ID ${res?.collegeCode}. Welcome email with Set Password link queued.`);
      setShowIssueModal(false);
      setIssueForm({ collegeId: '', email: '', name: '' });
      await Promise.all([fetchSubAdmins(1), fetchColleges()]);
      setPage(1);
    } catch (err) {
      setError(err.message || 'Failed to issue sub-admin account.');
    } finally {
      setIssuing(false);
    }
  };

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header sa-header-row">
          <div>
            <h1>College Sub-Admins</h1>
            <p className="text-muted">Monitor, suspend, delete, or re-issue college administrator accounts</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setShowIssueModal(true)}>
            + Issue Sub-Admin
          </button>
        </div>

        {error && <div className="feedback-banner feedback-banner--error">{error}</div>}
        {feedback && <div className="feedback-banner feedback-banner--success">{feedback}</div>}

        <div className="ca-filter-bar">
          <input
            type="text"
            className="form-input"
            placeholder="Search name, email, or College ID..."
            style={{ maxWidth: 280, flex: '1 1 220px' }}
            value={searchInput}
            onChange={(e) => { setSearchInput(e.target.value); setPage(1); }}
          />
          <select
            className="form-input"
            style={{ width: 'auto', minWidth: 180 }}
            value={collegeFilter}
            onChange={(e) => { setCollegeFilter(e.target.value); setPage(1); }}
            aria-label="Filter by college"
          >
            <option value="">All Colleges</option>
            {colleges.map((c) => (
              <option key={c._id} value={c._id}>{c.name}</option>
            ))}
          </select>
          <select
            className="form-input"
            style={{ width: 'auto' }}
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            aria-label="Filter by status"
          >
            <option value="">All Status</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
        </div>

        <div className="card table-wrapper">
          <table className="data-table">
            <thead className="table-head">
              <tr>
                <th className="table-cell table-cell--header">Sub-Admin</th>
                <th className="table-cell table-cell--header">College</th>
                <th className="table-cell table-cell--header">College ID</th>
                <th className="table-cell table-cell--header">Status</th>
                <th className="table-cell table-cell--header">Activity Summary</th>
                <th className="table-cell table-cell--header">Last Login</th>
                <th className="table-cell table-cell--header">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="7" className="table-cell" style={{ textAlign: 'center', padding: 28 }}><span className="spinner" /> Loading...</td></tr>
              ) : subAdmins.length === 0 ? (
                <tr><td colSpan="7" className="table-cell text-muted" style={{ textAlign: 'center', padding: 28 }}>No sub-admin accounts found.</td></tr>
              ) : subAdmins.map((sa) => (
                <tr key={sa._id} className="table-row">
                  <td className="table-cell">
                    <div style={{ fontWeight: 600 }}>{sa.name}</div>
                    <div className="sa-subtext">{sa.email}</div>
                  </td>
                  <td className="table-cell">
                    {sa.college?._id ? (
                      <Link to={`/admin/colleges/${sa.college._id}`} style={{ color: 'var(--clr-primary)', textDecoration: 'none', fontWeight: 500 }}>
                        {sa.college.name}
                      </Link>
                    ) : '—'}
                  </td>
                  <td className="table-cell">
                    <span className="ca-code-pill">{sa.collegeLoginId || sa.college?.collegeCode || '—'}</span>
                  </td>
                  <td className="table-cell">
                    <span className={`badge ${sa.isSuspended ? 'badge-danger' : 'badge-success'}`}>
                      {sa.isSuspended ? 'Suspended' : 'Active'}
                    </span>
                  </td>
                  <td className="table-cell">
                    <div style={{ fontSize: '0.84rem' }}>
                      <strong>{sa.stats?.verificationsCount || 0}</strong> verified •{' '}
                      <strong>{sa.stats?.rejectionsCount || 0}</strong> rejected
                    </div>
                    <div className="sa-subtext">{sa.stats?.totalActions || 0} total logged actions</div>
                  </td>
                  <td className="table-cell text-muted" style={{ whiteSpace: 'nowrap' }}>
                    {sa.lastLoginAt ? new Date(sa.lastLoginAt).toLocaleString() : 'Never'}
                  </td>
                  <td className="table-cell">
                    <div className="sa-actions-cell">
                      <Link
                        to={`/admin/activity-logs?actorId=${sa._id}&actorRole=college_admin`}
                        className="btn btn-outline btn-sm"
                      >
                        Activity
                      </Link>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busyId === sa._id}
                        onClick={() => handleToggleSuspend(sa)}
                      >
                        {sa.isSuspended ? 'Reactivate' : 'Suspend'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: 'var(--clr-danger)' }}
                        onClick={() => setDeleteTarget(sa)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!loading && total > 0 && (
          <div className="ca-pagination">
            <span className="text-muted" style={{ fontSize: '0.85rem' }}>
              Page {page} of {totalPages} ({total} sub-admin{total !== 1 ? 's' : ''})
            </span>
            {totalPages > 1 && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>← Previous</button>
                <button className="btn btn-outline btn-sm" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next →</button>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          className="modal-overlay-custom"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-sa-title"
          onClick={() => setDeleteTarget(null)}
        >
          <div className="card" style={{ width: 440, maxWidth: '92%' }} onClick={(e) => e.stopPropagation()}>
            <h2 id="delete-sa-title" style={{ marginTop: 0 }}>Delete Sub-Admin?</h2>
            <div className="sa-warning-box">
              Deleting <strong>{deleteTarget.name}</strong> ({deleteTarget.email}) immediately revokes
              their access and invalidates all active sessions.{' '}
              <strong>Their historical audit logs will be preserved.</strong>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                style={{ background: 'var(--clr-danger)', borderColor: 'var(--clr-danger)' }}
                onClick={handleConfirmDelete}
                disabled={deleting}
              >
                {deleting ? 'Deleting...' : 'Delete Sub-Admin'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Issue New Sub-Admin Modal */}
      {showIssueModal && (
        <div
          className="modal-overlay-custom"
          role="dialog"
          aria-modal="true"
          aria-labelledby="issue-sa-title"
          onClick={() => setShowIssueModal(false)}
        >
          <div className="card" style={{ width: 460, maxWidth: '92%' }} onClick={(e) => e.stopPropagation()}>
            <h2 id="issue-sa-title" style={{ marginTop: 0 }}>Issue Sub-Admin Account</h2>
            <p className="text-muted" style={{ fontSize: '0.88rem', marginTop: -6 }}>
              Creates a sub-admin for a college that does not currently have one and emails a one-time Set Password link.
            </p>
            <form onSubmit={handleIssueSubmit}>
              <div className="form-group">
                <label htmlFor="issue-college" className="form-label">College *</label>
                <select
                  id="issue-college"
                  className="form-input"
                  value={issueForm.collegeId}
                  onChange={(e) => setIssueForm((f) => ({ ...f, collegeId: e.target.value }))}
                  required
                >
                  <option value="">Select a college...</option>
                  {colleges.map((c) => (
                    <option key={c._id} value={c._id}>
                      {c.name}{c.collegeCode ? ` (${c.collegeCode})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="issue-email" className="form-label">Sub-Admin Email *</label>
                <input
                  id="issue-email"
                  type="email"
                  className="form-input"
                  placeholder="coordinator@college.edu"
                  value={issueForm.email}
                  onChange={(e) => setIssueForm((f) => ({ ...f, email: e.target.value }))}
                  required
                />
              </div>
              <div className="form-group">
                <label htmlFor="issue-name" className="form-label">Display Name (optional)</label>
                <input
                  id="issue-name"
                  type="text"
                  className="form-input"
                  placeholder="Defaults to <College Name> Admin"
                  value={issueForm.name}
                  onChange={(e) => setIssueForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setShowIssueModal(false)} disabled={issuing}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={issuing}>
                  {issuing ? 'Issuing...' : 'Issue Sub-Admin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default SubAdmins;
