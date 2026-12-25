import { useState, useEffect, useCallback } from 'react';
import { Sidebar } from '../../components/layout/Sidebar';
import { collegeAdminService } from '../../services/collegeAdminService';
import '../../styles/CollegeAdmin/CollegeAdmin.css';

const ACTION_OPTIONS = [
  '',
  'COLLEGE_ADMIN_LOGIN',
  'VERIFY_STUDENT',
  'REJECT_STUDENT',
  'VERIFY_ALUMNI',
  'REJECT_ALUMNI',
  'SUSPEND_USER',
  'UNSUSPEND_USER',
  'VIEW_ID_PROOF',
];

const formatAction = (action) => String(action || '').replaceAll('_', ' ');

const actionBadgeClass = (action = '') => {
  if (action.startsWith('VERIFY')) return 'ca-action-badge ca-action-badge--success';
  if (action.startsWith('REJECT') || action.startsWith('SUSPEND')) return 'ca-action-badge ca-action-badge--danger';
  if (action.startsWith('VIEW')) return 'ca-action-badge ca-action-badge--warning';
  return 'ca-action-badge';
};

const MyActivity = () => {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  const fetchLogs = useCallback(async (targetPage = page) => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(targetPage), limit: '25' });
      if (actionFilter) params.set('action', actionFilter);
      const res = await collegeAdminService.getMyActivity(`?${params.toString()}`);
      setLogs(res?.logs || []);
      setTotal(res?.total || 0);
      setTotalPages(Math.max(1, res?.totalPages || 1));
    } catch (err) {
      setError(err.message || 'Failed to load activity history.');
    } finally {
      setLoading(false);
    }
  }, [actionFilter, page]);

  useEffect(() => {
    fetchLogs(page);
  }, [fetchLogs, page]);

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>Activity History</h1>
          <p className="text-muted">Audit log of actions taken by your college admin account</p>
        </div>

        {error && <div className="feedback-banner feedback-banner--error">{error}</div>}

        <div className="ca-filter-bar">
          <select
            className="form-input"
            style={{ width: 'auto', minWidth: 200 }}
            value={actionFilter}
            onChange={(e) => { setActionFilter(e.target.value); setPage(1); }}
            aria-label="Filter by action"
          >
            <option value="">All Actions</option>
            {ACTION_OPTIONS.filter(Boolean).map((act) => (
              <option key={act} value={act}>{formatAction(act)}</option>
            ))}
          </select>
        </div>

        <div className="card table-wrapper">
          <table className="data-table">
            <thead className="table-head">
              <tr>
                <th className="table-cell table-cell--header">Action</th>
                <th className="table-cell table-cell--header">Details</th>
                <th className="table-cell table-cell--header">Timestamp</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="3" className="table-cell" style={{ textAlign: 'center', padding: 28 }}><span className="spinner" /> Loading...</td></tr>
              ) : logs.length === 0 ? (
                <tr><td colSpan="3" className="table-cell text-muted" style={{ textAlign: 'center', padding: 28 }}>No activity records found.</td></tr>
              ) : logs.map((log) => (
                <tr key={log._id} className="table-row">
                  <td className="table-cell"><span className={actionBadgeClass(log.action)}>{formatAction(log.action)}</span></td>
                  <td className="table-cell">{log.details || '—'}</td>
                  <td className="table-cell text-muted" style={{ whiteSpace: 'nowrap' }}>{new Date(log.createdAt).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!loading && total > 0 && (
          <div className="ca-pagination">
            <span className="text-muted" style={{ fontSize: '0.85rem' }}>
              Page {page} of {totalPages} ({total} events)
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

export default MyActivity;
