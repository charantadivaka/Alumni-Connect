import { useState, useEffect } from 'react';
import { Sidebar } from '../../components/layout/Sidebar';
import { adminService } from '../../services/adminService';
import '../../styles/Admin/ContentModeration.css';

const ContentModeration = () => {
  const [activeTab, setActiveTab] = useState('jobs');
  const [jobs, setJobs] = useState([]);
  const [events, setEvents] = useState([]);
  const [forums, setForums] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [tabTotals, setTabTotals] = useState({ jobs: null, events: null, forums: null, users: null });
  
  // selected item for review
  const [selectedItem, setSelectedItem] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const handleTabChange = (tab) => {
    setSelectedItem(null);
    setPage(1);
    setActiveTab(tab);
  };

  useEffect(() => {
    let active = true;
    const loadCounts = async () => {
      const qs = '?page=1&limit=1';
      const [j, e, f, u] = await Promise.allSettled([
        adminService.getReportedJobs(qs),
        adminService.getReportedEvents(qs),
        adminService.getReportedForums(qs),
        adminService.getReportedUsers(qs),
      ]);
      if (!active) return;
      const getCount = (settled) => {
        if (settled.status !== 'fulfilled') return null;
        const val = settled.value;
        return Array.isArray(val) ? val.length : (val?.total ?? (val?.items?.length || 0));
      };
      setTabTotals({
        jobs: getCount(j),
        events: getCount(e),
        forums: getCount(f),
        users: getCount(u),
      });
    };
    loadCounts();
    return () => { active = false; };
  }, [refreshTick]);

  useEffect(() => {
    let active = true;
    const loadReports = async () => {
      setLoading(true);
      const qs = `?page=${page}&limit=20`;
      try {
        const unpack = (res, tabKey) => {
          const items = Array.isArray(res) ? res : (res?.items || []);
          const count = res?.total ?? items.length;
          setTotal(count);
          setTotalPages(Math.max(1, res?.totalPages || 1));
          setTabTotals(prev => ({ ...prev, [tabKey]: count }));
          return items;
        };
        if (activeTab === 'jobs') {
          const res = await adminService.getReportedJobs(qs);
          if (active) setJobs(unpack(res, 'jobs'));
        } else if (activeTab === 'events') {
          const res = await adminService.getReportedEvents(qs);
          if (active) setEvents(unpack(res, 'events'));
        } else if (activeTab === 'forums') {
          const res = await adminService.getReportedForums(qs);
          if (active) setForums(unpack(res, 'forums'));
        } else {
          const res = await adminService.getReportedUsers(qs);
          if (active) setUsers(unpack(res, 'users'));
        }
      } catch (err) {
        console.error(err);
      } finally {
        if (active) setLoading(false);
      }
    };
    loadReports();
    return () => { active = false; };
  }, [activeTab, page, refreshTick]);

  const TAB_TYPE_MAP = { jobs: 'job', events: 'event', forums: 'forum', users: 'user' };

  const handleAction = async (reportId, action) => {
    if (action === 'remove') {
      const label = activeTab === 'jobs' ? 'job' : activeTab === 'events' ? 'event' : 'forum thread';
      if (!window.confirm(`Permanently remove this ${label}? This cannot be undone.`)) return;
    } else if (action === 'suspend') {
      if (!window.confirm('Suspend this user account and revoke their active sessions?')) return;
    }
    try {
      await adminService.resolveReport(TAB_TYPE_MAP[activeTab], selectedItem._id, reportId, action);
      alert(`Report action '${action}' successful.`);
      setSelectedItem(null);
      setRefreshTick(t => t + 1);
    } catch (err) {
      alert(err.message || 'Failed to resolve report');
    }
  };

  // Status Badge Helper
  const getStatusBadge = (status) => {
    switch(status) {
      case 'Pending': return <span className="badge" style={{ backgroundColor: 'transparent', border: '1px solid #eab308', color: '#eab308' }}>🟡 Pending</span>;
      case 'Under Review': return <span className="badge" style={{ backgroundColor: 'transparent', border: '1px solid #3b82f6', color: '#3b82f6' }}>🔵 Under Review</span>;
      case 'Resolved': return <span className="badge" style={{ backgroundColor: 'transparent', border: '1px solid #22c55e', color: '#22c55e' }}>🟢 Resolved</span>;
      case 'Dismissed': return <span className="badge" style={{ backgroundColor: 'transparent', border: '1px solid #94a3b8', color: '#94a3b8' }}>⚪ Dismissed</span>;
      default: return null;
    }
  };

  const getStatusIcon = (status) => {
    switch(status) {
      case 'Pending': return '🟡';
      case 'Under Review': return '🔵';
      case 'Resolved': return '🟢';
      case 'Dismissed': return '⚪';
      default: return '';
    }
  }

  // Determine overall status for card based on reports
  const getOverallStatus = (item) => {
    const hasPending = item.reports?.some(r => r.status === 'Pending');
    const hasUnderReview = item.reports?.some(r => r.status === 'Under Review');
    if (hasPending) return 'Pending';
    if (hasUnderReview) return 'Under Review';
    return 'Resolved/Dismissed';
  };

  const renderReviewView = () => {
    if (!selectedItem) return null;

    return (
      <div className="card fade-in" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <button className="btn btn-ghost" style={{ alignSelf: 'flex-start', padding: 0 }} onClick={() => setSelectedItem(null)}>
          ← Back to List
        </button>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '30px' }}>
          {/* Content Details */}
          <div style={{ padding: 'var(--sp-md)', backgroundColor: 'var(--clr-bg-alt)', borderRadius: 'var(--rad-md)' }}>
            <h3 style={{ marginTop: 0, marginBottom: '5px', borderBottom: '1px solid var(--clr-border)', paddingBottom: '10px' }}>
              Reported {activeTab === 'jobs' ? 'Job' : activeTab === 'events' ? 'Event' : activeTab === 'forums' ? 'Forum Thread' : 'User'}
            </h3>
            
            <h2 style={{ marginBottom: '5px' }}>{selectedItem.title || selectedItem.name}</h2>
            {activeTab === 'jobs' ? (
              <>
                <p className="text-muted" style={{ marginBottom: '15px' }}>{selectedItem.company} • {selectedItem.location}</p>
                <div style={{ display: 'flex', gap: '8px', marginBottom: '15px', flexWrap: 'wrap' }}>
                  <span className="badge badge-ghost">{selectedItem.jobType}</span>
                  {selectedItem.ctc && <span className="badge badge-ghost">CTC: {selectedItem.ctc}</span>}
                </div>
              </>
            ) : activeTab === 'events' ? (
              <>
                <p className="text-muted" style={{ marginBottom: '15px' }}>📅 {new Date(selectedItem.date).toLocaleString()} • 📍 {selectedItem.location || 'Online'}</p>
                <span className="badge badge-ghost" style={{ marginBottom: '15px' }}>{selectedItem.category}</span>
              </>
            ) : activeTab === 'forums' ? (
              <>
                <span className="badge badge-ghost" style={{ marginBottom: '15px' }}>{selectedItem.category}</span>
              </>
            ) : (
              <>
                <p className="text-muted" style={{ marginBottom: '15px' }}>{selectedItem.email} • {selectedItem.role}</p>
                {selectedItem.isSuspended && <span className="badge badge-danger" style={{ marginBottom: '15px' }}>Suspended</span>}
              </>
            )}

            <div style={{ maxHeight: '200px', overflowY: 'auto', marginBottom: '15px', padding: '10px', backgroundColor: 'var(--clr-bg)', borderRadius: 'var(--rad-sm)' }}>
              <p className="text-sm" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                {selectedItem.description || selectedItem.content || (selectedItem.company ? `${selectedItem.company} — ${selectedItem.department || ''}` : 'User account')}
              </p>
            </div>

            <p className="text-sm">
              <strong>{activeTab === 'users' ? 'Account:' : 'Posted by:'}</strong>{' '}
              {(activeTab === 'jobs' ? selectedItem.postedBy?.name : activeTab === 'events' ? selectedItem.createdBy?.name : activeTab === 'forums' ? selectedItem.author?.name : selectedItem.name) || 'Unknown'} 🎓
            </p>
          </div>

          {/* Reports Review */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
            <h3 style={{ marginTop: 0, marginBottom: '5px', borderBottom: '1px solid var(--clr-border)', paddingBottom: '10px' }}>
              Reports ({selectedItem.reports?.length || 0})
            </h3>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '15px', maxHeight: '400px', overflowY: 'auto', paddingRight: '10px' }}>
              {selectedItem.reports?.map((report, idx) => (
                <div key={report._id || idx} style={{ padding: 'var(--sp-md)', border: '1px solid var(--clr-border)', borderRadius: 'var(--rad-sm)', position: 'relative' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
                    <span className="text-sm text-muted">REPORT #{report._id ? String(report._id).slice(-6) : '------'}</span>
                    {getStatusBadge(report.status)}
                  </div>
                  
                  <p className="text-sm" style={{ marginBottom: '5px' }}>
                    <strong>Reason:</strong> {report.reason}
                  </p>
                  <p className="text-sm text-faint" style={{ marginBottom: '15px' }}>
                    Reported by {report.reportedBy?.name || 'Unknown'} on {new Date(report.createdAt).toLocaleDateString()}
                  </p>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderTop: '1px dashed var(--clr-border)', paddingTop: '15px' }}>
                    <span className="text-sm" style={{ fontWeight: 600 }}>ADMIN ACTION</span>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button className="btn btn-sm btn-ghost" onClick={() => handleAction(report._id, 'dismiss')} disabled={report.status === 'Dismissed'}>
                        Dismiss Report
                      </button>
                      {activeTab !== 'users' && (
                        <button className="btn btn-sm" style={{ backgroundColor: 'var(--clr-danger)', borderColor: 'var(--clr-danger)' }} onClick={() => handleAction(report._id, 'remove')}>
                          Remove {activeTab === 'jobs' ? 'Job' : activeTab === 'events' ? 'Event' : 'Thread'}
                        </button>
                      )}
                      <button className="btn btn-sm" style={{ backgroundColor: '#f59e0b', borderColor: '#f59e0b' }} onClick={() => handleAction(report._id, 'warn')} disabled={report.status === 'Resolved'}>
                        Warn User
                      </button>
                      <button className="btn btn-sm" style={{ backgroundColor: '#dc2626', borderColor: '#dc2626' }} onClick={() => handleAction(report._id, 'suspend')} disabled={report.status === 'Resolved'}>
                        Suspend User
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const currentList = activeTab === 'jobs' ? jobs : activeTab === 'events' ? events : activeTab === 'forums' ? forums : users;

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>Content Moderation</h1>
          <p>Review and manage community-reported jobs, events, forum threads, and users</p>
        </div>

        <div className="moderation-tabs">
          <button
            className={`btn ${activeTab === 'jobs' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => handleTabChange('jobs')}
          >
            Reported Jobs{tabTotals.jobs !== null ? ` (${tabTotals.jobs})` : ''}
          </button>
          <button
            className={`btn ${activeTab === 'events' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => handleTabChange('events')}
          >
            Reported Events{tabTotals.events !== null ? ` (${tabTotals.events})` : ''}
          </button>
          <button
            className={`btn ${activeTab === 'forums' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => handleTabChange('forums')}
          >
            Reported Forums{tabTotals.forums !== null ? ` (${tabTotals.forums})` : ''}
          </button>
          <button
            className={`btn ${activeTab === 'users' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => handleTabChange('users')}
          >
            Reported Users{tabTotals.users !== null ? ` (${tabTotals.users})` : ''}
          </button>
        </div>

        {loading ? (
          <div className="loading-state"><span className="spinner" /> Loading...</div>
        ) : selectedItem ? (
          renderReviewView()
        ) : (
          <div className="grid-2">
            {currentList.length === 0 ? (
              <p>No reported {activeTab} found.</p>
            ) : currentList.map(item => {
              const status = getOverallStatus(item);
              return (
                <div key={item._id} className="card reported-card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                  <div className="reported-card-header">
                    <div>
                      <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <h3 className="reported-card-title">{item.title || item.name}</h3>
                        <span title={status}>{getStatusIcon(status)}</span>
                      </div>
                      
                      {activeTab === 'jobs' ? (
                        <p className="text-muted reported-card-sub">{item.company} — {item.location}</p>
                      ) : activeTab === 'events' ? (
                        <p className="text-muted reported-card-sub">{new Date(item.date).toLocaleDateString()} — {item.location}</p>
                      ) : activeTab === 'forums' ? (
                        <p className="text-muted reported-card-sub">{item.category}</p>
                      ) : (
                        <p className="text-muted reported-card-sub">{item.email} — {item.role}</p>
                      )}
                      
                      <p className="text-sm reported-info">
                        <strong>{activeTab === 'users' ? 'Account:' : 'Posted by:'}</strong>{' '}
                        {(activeTab === 'jobs' ? item.postedBy?.name : activeTab === 'events' ? item.createdBy?.name : activeTab === 'forums' ? item.author?.name : item.name) || 'Unknown User'}
                      </p>
                      <p className="text-sm reported-count">
                        <strong>Total Reports:</strong> {item.reports?.length || 0}
                      </p>
                    </div>
                  </div>
                  
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '15px' }}>
                    <div className="reported-date text-sm text-faint">
                      Posted: {new Date(item.createdAt).toLocaleDateString()}
                    </div>
                    <button className="btn btn-sm btn-primary" onClick={() => setSelectedItem(item)}>
                      Review Content
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {!loading && !selectedItem && total > 0 && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, flexWrap: 'wrap', gap: 12 }}>
            <span className="text-muted" style={{ fontSize: '0.85rem' }}>Page {page} of {totalPages} ({total} active reported items)</span>
            {totalPages > 1 && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>← Previous</button>
                <button className="btn btn-outline btn-sm" disabled={page >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>Next →</button>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
};

export default ContentModeration;
