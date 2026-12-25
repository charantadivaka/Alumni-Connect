import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { collegeAdminService } from '../../services/collegeAdminService';
import '../../styles/CollegeAdmin/CollegeAdmin.css';

const formatAction = (action) => String(action || '').replaceAll('_', ' ');

const actionBadgeClass = (action = '') => {
  if (action.startsWith('VERIFY')) return 'ca-action-badge ca-action-badge--success';
  if (action.startsWith('REJECT') || action.startsWith('SUSPEND')) return 'ca-action-badge ca-action-badge--danger';
  if (action.startsWith('VIEW')) return 'ca-action-badge ca-action-badge--warning';
  return 'ca-action-badge';
};

const CollegeAdminDashboard = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    collegeAdminService.getDashboard()
      .then(setData)
      .catch((err) => setError(err.message || 'Failed to load dashboard.'))
      .finally(() => setLoading(false));
  }, []);

  const copyCode = async (code) => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  if (loading) {
    return (
      <div className="dashboard-layout">
        <Sidebar />
        <main className="dashboard-main"><div className="loading-state"><span className="spinner" /> Loading dashboard...</div></main>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="dashboard-layout">
        <Sidebar />
        <main className="dashboard-main">
          <div className="feedback-banner feedback-banner--error">{error || 'Unable to load college dashboard.'}</div>
        </main>
      </div>
    );
  }

  const { college, stats, recentActivity = [] } = data;
  const expiryText = college.subscriptionExpiry
    ? new Date(college.subscriptionExpiry).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16 }}>
          <div>
            <h1>{college.name}</h1>
            <p className="text-muted" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span>College Admin Dashboard</span>
              {college.collegeCode && (
                <button
                  type="button"
                  className="ca-code-pill"
                  onClick={() => copyCode(college.collegeCode)}
                  title="Click to copy College ID"
                  style={{ cursor: 'pointer' }}
                >
                  <span>{college.collegeCode}</span>
                  <span style={{ fontSize: '0.72rem', opacity: 0.85 }}>{copied ? '✓ Copied' : 'Copy'}</span>
                </button>
              )}
            </p>
          </div>
          <div className="card" style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className={`badge ${college.subscriptionStatus === 'Active' ? 'badge-success' : 'badge-danger'}`}>
              {college.subscriptionStatus}
            </span>
            <span className="text-muted" style={{ fontSize: '0.84rem' }}>Valid until {expiryText}</span>
          </div>
        </div>

        <div className="ca-stats-grid">
          <div className="card ca-stat-card">
            <span className="ca-stat-label">Total Students</span>
            <span className="ca-stat-value">{stats.totalStudents}</span>
          </div>
          <div className="card ca-stat-card">
            <span className="ca-stat-label">Total Alumni</span>
            <span className="ca-stat-value">{stats.totalAlumni}</span>
          </div>
          <Link to="/college-admin/verification?role=student" className="card ca-stat-card" style={{ textDecoration: 'none', color: 'inherit' }}>
            <span className="ca-stat-label">Pending Students</span>
            <span className="ca-stat-value" style={{ color: stats.pendingStudents > 0 ? 'var(--clr-warning, #d97706)' : undefined }}>
              {stats.pendingStudents}
            </span>
          </Link>
          <Link to="/college-admin/verification?role=alumni" className="card ca-stat-card" style={{ textDecoration: 'none', color: 'inherit' }}>
            <span className="ca-stat-label">Pending Alumni</span>
            <span className="ca-stat-value" style={{ color: stats.pendingAlumni > 0 ? 'var(--clr-warning, #d97706)' : undefined }}>
              {stats.pendingAlumni}
            </span>
          </Link>
          <div className="card ca-stat-card">
            <span className="ca-stat-label">Verified Members</span>
            <span className="ca-stat-value" style={{ color: 'var(--clr-success)' }}>{stats.verifiedCount}</span>
          </div>
          <div className="card ca-stat-card">
            <span className="ca-stat-label">Rejected</span>
            <span className="ca-stat-value">{stats.rejectedCount}</span>
          </div>
          <div className="card ca-stat-card">
            <span className="ca-stat-label">Suspended</span>
            <span className="ca-stat-value" style={{ color: stats.suspendedCount > 0 ? 'var(--clr-danger)' : undefined }}>
              {stats.suspendedCount}
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 24 }}>
          <Link to="/college-admin/verification?role=student" className="btn btn-primary">Verify Students ({stats.pendingStudents})</Link>
          <Link to="/college-admin/verification?role=alumni" className="btn btn-outline">Verify Alumni ({stats.pendingAlumni})</Link>
          <Link to="/college-admin/users" className="btn btn-outline">Manage Students & Alumni</Link>
          <Link to="/college-admin/activity" className="btn btn-ghost">View Full Activity →</Link>
        </div>

        <div className="card table-wrapper">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Recent Activity</h2>
            <Link to="/college-admin/activity" className="btn btn-ghost btn-sm">See all</Link>
          </div>
          <table className="data-table">
            <thead className="table-head">
              <tr>
                <th className="table-cell table-cell--header">Action</th>
                <th className="table-cell table-cell--header">Details</th>
                <th className="table-cell table-cell--header">Time</th>
              </tr>
            </thead>
            <tbody>
              {recentActivity.length === 0 ? (
                <tr>
                  <td colSpan="3" className="table-cell text-muted" style={{ textAlign: 'center', padding: 24 }}>
                    No recent activity recorded yet.
                  </td>
                </tr>
              ) : recentActivity.map((log) => (
                <tr key={log._id} className="table-row">
                  <td className="table-cell"><span className={actionBadgeClass(log.action)}>{formatAction(log.action)}</span></td>
                  <td className="table-cell">{log.details || '—'}</td>
                  <td className="table-cell text-muted" style={{ whiteSpace: 'nowrap' }}>
                    {new Date(log.createdAt).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
};

export default CollegeAdminDashboard;
