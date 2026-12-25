import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { adminService } from '../../services/adminService';
import { useDebounce } from '../../hooks/useDebounce';
import '../../styles/CollegeAdmin/CollegeAdmin.css';

const ACTION_OPTIONS = [
  'COLLEGE_PROVISIONED',
  'COLLEGE_ADMIN_LOGIN',
  'VERIFY_STUDENT',
  'REJECT_STUDENT',
  'VERIFY_ALUMNI',
  'REJECT_ALUMNI',
  'SUSPEND_USER',
  'UNSUSPEND_USER',
  'VIEW_ID_PROOF',
  'SUSPEND_SUB_ADMIN',
  'UNSUSPEND_SUB_ADMIN',
  'DELETE_SUB_ADMIN',
  'ISSUE_SUB_ADMIN',
];

const formatAction = (action) => String(action || '').replaceAll('_', ' ');

const actionBadgeClass = (action = '') => {
  if (action.startsWith('VERIFY') || action.startsWith('ISSUE') || action.startsWith('COLLEGE_PROVISIONED')) {
    return 'ca-action-badge ca-action-badge--success';
  }
  if (action.startsWith('REJECT') || action.startsWith('SUSPEND') || action.startsWith('DELETE')) {
    return 'ca-action-badge ca-action-badge--danger';
  }
  if (action.startsWith('VIEW')) {
    return 'ca-action-badge ca-action-badge--warning';
  }
  return 'ca-action-badge';
};

const ActivityLogs = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [logs, setLogs] = useState([]);
  const [colleges, setColleges] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [actorRole, setActorRole] = useState(searchParams.get('actorRole') || 'all');
  const [collegeId, setCollegeId] = useState(searchParams.get('collegeId') || '');
  const [actorId, setActorId] = useState(searchParams.get('actorId') || '');
  const [action, setAction] = useState(searchParams.get('action') || '');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);

  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    adminService.getColleges()
      .then((list) => setColleges(Array.isArray(list) ? list : []))
      .catch(() => setColleges([]));
  }, []);

  const fetchLogs = useCallback(async (targetPage = page) => {
    try {
      setLoading(true);
      setError('');
      const params = new URLSearchParams({ page: String(targetPage), limit: '25' });
      if (actorRole && actorRole !== 'all') params.set('actorRole', actorRole);
      if (collegeId) params.set('collegeId', collegeId);
      if (actorId) params.set('actorId', actorId);
      if (action) params.set('action', action);
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', `${toDate}T23:59:59.999Z`);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const res = await adminService.getActivityLogs(`?${params.toString()}`);
      setLogs(res?.logs || []);
      setTotal(res?.total || 0);
      setTotalPages(Math.max(1, res?.totalPages || 1));
    } catch (err) {
      setError(err.message || 'Failed to load activity logs.');
    } finally {
      setLoading(false);
    }
  }, [actorRole, collegeId, actorId, action, fromDate, toDate, debouncedSearch, page]);

  useEffect(() => {
    fetchLogs(page);
  }, [fetchLogs, page]);

  const clearFilters = () => {
    setActorRole('all');
    setCollegeId('');
    setActorId('');
    setAction('');
    setFromDate('');
    setToDate('');
    setSearchInput('');
    setPage(1);
    setSearchParams({}, { replace: true });
  };

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h1>Activity Logs</h1>
            <p className="text-muted">Audit trail of actions performed by college sub-admins and super admins (retained 90 days)</p>
          </div>
          {(actorId || collegeId || action || fromDate || toDate || searchInput || actorRole !== 'all') && (
            <button type="button" className="btn btn-outline btn-sm" onClick={clearFilters}>
              Clear Filters
            </button>
          )}
        </div>

        {error && <div className="feedback-banner feedback-banner--error">{error}</div>}

        <div className="ca-filter-bar">
          <input
            type="text"
            className="form-input"
            placeholder="Search actor, College ID, or details..."
            style={{ maxWidth: 260, flex: '1 1 200px' }}
            value={searchInput}
            onChange={(e) => { setSearchInput(e.target.value); setPage(1); }}
          />
          <select className="form-input" style={{ width: 'auto' }} value={actorRole} onChange={(e) => { setActorRole(e.target.value); setPage(1); }} aria-label="Filter by actor role">
            <option value="all">All Actors</option>
            <option value="college_admin">Sub-Admins</option>
            <option value="admin">Super Admins</option>
          </select>
          <select className="form-input" style={{ width: 'auto', minWidth: 160 }} value={collegeId} onChange={(e) => { setCollegeId(e.target.value); setPage(1); }} aria-label="Filter by college">
            <option value="">All Colleges</option>
            {colleges.map((c) => (
              <option key={c._id} value={c._id}>{c.name}</option>
            ))}
          </select>
          <select className="form-input" style={{ width: 'auto', minWidth: 170 }} value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} aria-label="Filter by action">
            <option value="">All Actions</option>
            {ACTION_OPTIONS.map((act) => (
              <option key={act} value={act}>{formatAction(act)}</option>
            ))}
          </select>
          <input type="date" className="form-input" style={{ width: 'auto' }} value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPage(1); }} aria-label="From date" />
          <input type="date" className="form-input" style={{ width: 'auto' }} value={toDate} onChange={(e) => { setToDate(e.target.value); setPage(1); }} aria-label="To date" />
        </div>

        <div className="card table-wrapper">
          <table className="data-table">
            <thead className="table-head">
              <tr>
                <th className="table-cell table-cell--header">Actor</th>
                <th className="table-cell table-cell--header">College</th>
                <th className="table-cell table-cell--header">Action</th>
                <th className="table-cell table-cell--header">Details</th>
                <th className="table-cell table-cell--header">IP</th>
                <th className="table-cell table-cell--header">Time</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan="6" className="table-cell" style={{ textAlign: 'center', padding: 28 }}><span className="spinner" /> Loading...</td></tr>
              ) : logs.length === 0 ? (
                <tr><td colSpan="6" className="table-cell text-muted" style={{ textAlign: 'center', padding: 28 }}>No audit log entries match your filters.</td></tr>
              ) : logs.map((log) => (
                <tr key={log._id} className="table-row">
                  <td className="table-cell">
                    <div style={{ fontWeight: 600 }}>{log.actorName || 'System Admin'}</div>
                    <div className="text-muted" style={{ fontSize: '0.78rem' }}>
                      {log.actorEmail || '—'} • {log.actorRole === 'college_admin' ? 'Sub-Admin' : 'Super Admin'}
                    </div>
                  </td>
                  <td className="table-cell">
                    <div>{log.collegeId?.name || 'Platform'}</div>
                    {(log.actorCollegeCode || log.collegeId?.collegeCode) && (
                      <code style={{ fontSize: '0.75rem', color: 'var(--clr-primary)' }}>
                        {log.actorCollegeCode || log.collegeId?.collegeCode}
                      </code>
                    )}
                  </td>
                  <td className="table-cell"><span className={actionBadgeClass(log.action)}>{formatAction(log.action)}</span></td>
                  <td className="table-cell">{log.details || '—'}</td>
                  <td className="table-cell text-muted" style={{ fontSize: '0.8rem' }}>{log.ip || '—'}</td>
                  <td className="table-cell text-muted" style={{ whiteSpace: 'nowrap', fontSize: '0.82rem' }}>
                    {new Date(log.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!loading && total > 0 && (
          <div className="ca-pagination">
            <span className="text-muted" style={{ fontSize: '0.85rem' }}>
              Page {page} of {totalPages} ({total} event{total !== 1 ? 's' : ''})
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

export default ActivityLogs;
