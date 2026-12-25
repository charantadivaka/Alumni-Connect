import { useState, useEffect, useCallback } from 'react';
import { Sidebar } from '../../components/layout/Sidebar';
import { collegeAdminService } from '../../services/collegeAdminService';
import { useDebounce } from '../../hooks/useDebounce';
import '../../styles/CollegeAdmin/CollegeAdmin.css';

const statusBadge = (status) => {
  if (status === 'Verified') return 'badge badge-success';
  if (status === 'Rejected') return 'badge badge-danger';
  return 'badge badge-warning';
};

const CollegeUsers = () => {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [role, setRole] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [accountStatus, setAccountStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [busyId, setBusyId] = useState(null);

  const fetchUsers = useCallback(async (targetPage = page) => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(targetPage), limit: '25' });
      if (role) params.set('role', role);
      if (verificationStatus) params.set('verificationStatus', verificationStatus);
      if (accountStatus) params.set('accountStatus', accountStatus);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await collegeAdminService.getUsers(`?${params.toString()}`);
      setUsers(res?.users || []);
      setTotal(res?.total || 0);
      setTotalPages(Math.max(1, res?.totalPages || 1));
    } catch (err) {
      setError(err.message || 'Failed to load college users.');
    } finally {
      setLoading(false);
    }
  }, [role, verificationStatus, accountStatus, debouncedSearch, page]);

  useEffect(() => {
    fetchUsers(page);
  }, [fetchUsers, page]);

  const handleToggleSuspend = async (member) => {
    const verb = member.isSuspended ? 'unsuspend' : 'suspend';
    if (!window.confirm(`Are you sure you want to ${verb} ${member.name}?`)) return;
    try {
      setBusyId(member._id);
      setError('');
      setFeedback('');
      await collegeAdminService.toggleSuspendMember(member._id);
      setFeedback(`${member.name} has been ${member.isSuspended ? 'unsuspended' : 'suspended'}.`);
      await fetchUsers(page);
    } catch (err) {
      setError(err.message || `Failed to ${verb} user.`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>Students & Alumni</h1>
          <p className="text-muted">Manage verification and account status for members of your college</p>
        </div>

        {error && <div className="feedback-banner feedback-banner--error">{error}</div>}
        {feedback && <div className="feedback-banner feedback-banner--success">{feedback}</div>}

        <div className="ca-filter-bar">
          <input
            type="text"
            className="form-input"
            placeholder="Search name, email, or roll number..."
            style={{ maxWidth: 280, flex: '1 1 200px' }}
            value={searchInput}
            onChange={(e) => { setSearchInput(e.target.value); setPage(1); }}
          />
          <select className="form-input" style={{ width: 'auto' }} value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
            <option value="">All Roles</option>
            <option value="student">Students</option>
            <option value="alumni">Alumni</option>
          </select>
          <select className="form-input" style={{ width: 'auto' }} value={verificationStatus} onChange={(e) => { setVerificationStatus(e.target.value); setPage(1); }}>
            <option value="">All Verification</option>
            <option value="Pending">Pending</option>
            <option value="Verified">Verified</option>
            <option value="Rejected">Rejected</option>
          </select>
          <select className="form-input" style={{ width: 'auto' }} value={accountStatus} onChange={(e) => { setAccountStatus(e.target.value); setPage(1); }}>
            <option value="">All Account Status</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
          </select>
        </div>

        <div className="card table-wrapper">
          <table className="data-table">
            <thead className="table-head">
              <tr>
                <th className="table-cell table-cell--header">Member</th>
                <th className="table-cell table-cell--header">Role</th>
                <th className="table-cell table-cell--header">Roll No.</th>
                <th className="table-cell table-cell--header">Verification</th>
                <th className="table-cell table-cell--header">Account</th>
                <th className="table-cell table-cell--header">Verified On</th>
                <th className="table-cell table-cell--header">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="7" className="table-cell" style={{ textAlign: 'center', padding: 28 }}><span className="spinner" /> Loading...</td></tr>
              ) : users.length === 0 ? (
                <tr><td colSpan="7" className="table-cell text-muted" style={{ textAlign: 'center', padding: 28 }}>No members match your filters.</td></tr>
              ) : users.map((u) => (
                <tr key={u._id} className="table-row">
                  <td className="table-cell">
                    <div style={{ fontWeight: 600 }}>{u.name}</div>
                    <div className="text-muted" style={{ fontSize: '0.8rem' }}>{u.email}</div>
                  </td>
                  <td className="table-cell" style={{ textTransform: 'capitalize' }}>{u.role}</td>
                  <td className="table-cell"><code>{u.collegeRollNumber || '—'}</code></td>
                  <td className="table-cell"><span className={statusBadge(u.verificationStatus)}>{u.verificationStatus}</span></td>
                  <td className="table-cell">
                    <span className={`badge ${u.isSuspended ? 'badge-danger' : 'badge-success'}`}>
                      {u.isSuspended ? 'Suspended' : 'Active'}
                    </span>
                  </td>
                  <td className="table-cell text-muted">
                    {u.verifiedAt ? new Date(u.verifiedAt).toLocaleDateString() : '—'}
                  </td>
                  <td className="table-cell">
                    <button
                      type="button"
                      className={`btn btn-sm ${u.isSuspended ? 'btn-outline' : 'btn-ghost'}`}
                      style={u.isSuspended ? undefined : { color: 'var(--clr-danger)' }}
                      disabled={busyId === u._id}
                      onClick={() => handleToggleSuspend(u)}
                    >
                      {u.isSuspended ? 'Unsuspend' : 'Suspend'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!loading && total > 0 && (
          <div className="ca-pagination">
            <span className="text-muted" style={{ fontSize: '0.85rem' }}>
              Page {page} of {totalPages} ({total} members)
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
    </div>
  );
};

export default CollegeUsers;
