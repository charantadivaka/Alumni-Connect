import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useSocket } from '../../context/SocketContext';
import { useEffect, useState, useCallback, useContext } from 'react';
import { notificationService, messageService } from '../../services/messageService';
import { HubShellContext } from './HubShellContext';
import './Sidebar.css';

/* ── Student top-level nav items ──────────────────────────────────────── */
const studentLinks = [
  { to: '/student/dashboard',  icon: '🏠', label: 'Home' },
  { to: '/student/network',    icon: '🔍', label: 'Network' },
  { to: '/student/circle',     icon: '👥', label: 'My Circle' },
  { to: '/student/jobs-hub',   icon: '💼', label: 'Jobs' },
  { to: '/student/community',  icon: '🌐', label: 'Community' },
  { to: '/student/saved',      icon: '🔖', label: 'Saved Items' },
  { to: '/student/messages',   icon: '💬', label: 'Messages' },
];

const alumniLinks = [
  { to: '/alumni/dashboard',    icon: '🏠', label: 'Home' },
  { to: '/alumni/network',      icon: '🔍', label: 'Network' },
  { to: '/alumni/jobs-hub',     icon: '💼', label: 'Job Hub' },
  { to: '/alumni/community',    icon: '🌐', label: 'Community' },
  { to: '/alumni/saved',        icon: '🔖', label: 'Saved Items' },
  { to: '/alumni/messages',     icon: '💬', label: 'Messages' },
];

const collegeAdminLinks = [
  { to: '/college-admin/dashboard',    icon: '🏠', label: 'Dashboard' },
  { to: '/college-admin/verification', icon: '✅', label: 'Verifications' },
  { to: '/college-admin/users',        icon: '👥', label: 'Students & Alumni' },
  { to: '/college-admin/activity',     icon: '📋', label: 'Activity History' },
];

const adminLinks = [
  { to: '/admin/dashboard',     icon: '🏠', label: 'Dashboard' },
  { to: '/admin/users',         icon: '👥', label: 'Users' },
  { to: '/admin/colleges',      icon: '🏛️', label: 'Colleges' },
  { to: '/admin/sub-admins',    icon: '🔑', label: 'Sub-Admins' },
  { to: '/admin/activity-logs', icon: '📋', label: 'Activity Logs' },
  { to: '/admin/verification',  icon: '✅', label: 'Verification Queue' },
  { to: '/admin/moderation',    icon: '🛡️', label: 'Moderation' },
  { to: '/admin/analytics',     icon: '📊', label: 'Analytics' },
];

const MOBILE_BREAKPOINT = 768;

export const Sidebar = ({ defaultOpen = true }) => {
  const insideHub = useContext(HubShellContext);
  if (insideHub) return null;
  return <SidebarInner defaultOpen={defaultOpen} />;
};

const SidebarInner = ({ defaultOpen = true }) => {
  const { user, logout } = useAuth();
  const socketCtx = useSocket();
  const socket = socketCtx?.socket;
  const location = useLocation();
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [isMobile, setIsMobile] = useState(window.innerWidth <= MOBILE_BREAKPOINT);
  const [mobileOpen, setMobileOpen] = useState(false);

  const links = user?.role === 'student'       ? studentLinks
              : user?.role === 'alumni'        ? alumniLinks
              : user?.role === 'college_admin' ? collegeAdminLinks
              : adminLinks;

  const profilePath = user?.role === 'admin'         ? '/admin/dashboard'
                    : user?.role === 'college_admin' ? '/college-admin/dashboard'
                    : `/${user?.role}/profile`;

  const displayRole = user?.role === 'college_admin' ? 'College Admin' : user?.role;

  // Detect mobile screen size
  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth <= MOBILE_BREAKPOINT;
      setIsMobile(mobile);
      if (!mobile) setMobileOpen(false);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const refreshUnreadMessages = useCallback(() => {
    if (!user) return;
    if (user.role === 'student' || user.role === 'alumni') {
      messageService.getThreads().then(threadsData => {
        const count = (Array.isArray(threadsData) ? threadsData : []).reduce(
          (sum, t) => sum + (t.unreadCount || 0),
          0
        );
        setUnread(count);
      }).catch(() => {});
    }
  }, [user]);

  useEffect(() => {
    refreshUnreadMessages();
  }, [location.pathname, refreshUnreadMessages]);

  useEffect(() => {
    if (!user) return;
    notificationService.getAll().then(res => {
      const list = Array.isArray(res) ? res : (res?.notifications || []);
      setNotifications(list);
    }).catch(() => {});
  }, [user]);

  useEffect(() => {
    window.addEventListener('messages:updated', refreshUnreadMessages);
    return () => window.removeEventListener('messages:updated', refreshUnreadMessages);
  }, [refreshUnreadMessages]);

  useEffect(() => {
    if (!socket) return;
    const onNewNotif = (notif) => {
      setNotifications(prev => [notif, ...prev]);
    };
    const onReceiveMsg = () => {
      refreshUnreadMessages();
    };
    socket.on('new_notification', onNewNotif);
    socket.on('receive_message', onReceiveMsg);
    return () => {
      socket.off('new_notification', onNewNotif);
      socket.off('receive_message', onReceiveMsg);
    };
  }, [socket, refreshUnreadMessages]);

  const unreadNotifCount = notifications.filter(n => !n.isRead).length;

  const handleNotificationClick = async (notif) => {
    if (!notif.isRead) {
      setNotifications(prev => prev.map(n => n._id === notif._id ? { ...n, isRead: true } : n));
      notificationService.markRead(notif._id).catch(() => {});
    }
    setNotifOpen(false);
    if (notif.link) navigate(notif.link);
  };

  const handleMarkAllNotifsRead = async () => {
    setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
    notificationService.markAllRead().catch(() => {});
  };

  // Close mobile sidebar on route change
  useEffect(() => {
    if (isMobile) setMobileOpen(false);
  }, [location.pathname, isMobile]);

  // Persist sidebar state in localStorage
  useEffect(() => {
    const saved = localStorage.getItem('sidebarOpen');
    if (saved !== null) setIsOpen(saved === 'true');
  }, []);

  const toggleDesktop = () => {
    setIsOpen(prev => {
      localStorage.setItem('sidebarOpen', String(!prev));
      return !prev;
    });
  };

  const sidebarW = isOpen ? '240px' : '64px';
  // On mobile, sidebar is hidden off-screen so content takes full width
  const effectiveSidebarW = isMobile ? '0px' : sidebarW;
  const showLabel = isOpen || isMobile;

  return (
    <>
      {/* Mobile FAB hamburger button */}
      {isMobile && (
        <button
          className="sidebar-mobile-fab"
          onClick={() => setMobileOpen(v => !v)}
          title="Open menu"
        >
          <span className="hamburger-line" />
          <span className="hamburger-line" />
          <span className="hamburger-line" />
        </button>
      )}

      {/* Mobile backdrop */}
      {isMobile && mobileOpen && (
        <div className="sidebar-backdrop" onClick={() => setMobileOpen(false)} />
      )}

      {/* Sidebar */}
      <aside
        className={`sidebar${isMobile && mobileOpen ? ' sidebar--mobile-open' : ''}`}
        style={isMobile ? undefined : { width: sidebarW }}
      >
        {/* Header */}
        <div className="sidebar-header">
          {!isMobile && (
            <button
              onClick={toggleDesktop}
              title={isOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              className="hamburger-btn"
            >
              <span className="hamburger-line" />
              <span className="hamburger-line" style={{ opacity: isOpen ? 1 : 0.7 }} />
              <span className="hamburger-line" />
            </button>
          )}

          {showLabel && (
            <Link to="/" className="sidebar-logo">
              <span className="sidebar-logo-icon">🎓</span>
              <span className="sidebar-logo-text">AlumniConnect</span>
            </Link>
          )}
        </div>

        {/* User profile pill (open state) */}
        {showLabel && (
          <Link
            to={profilePath}
            className="sidebar-user-pill-link"
          >
            <div className="sidebar-user-pill">
              <div className="avatar-placeholder avatar-sm" style={{ width: 30, height: 30, fontSize: '0.75rem', flexShrink: 0 }}>
                {user?.name?.[0]?.toUpperCase()}
              </div>
              <div style={{ overflow: 'hidden' }}>
                <div className="sidebar-user-name">{user?.name}</div>
                <div className="sidebar-user-role">{displayRole}</div>
              </div>
            </div>
          </Link>
        )}

        {/* Collapsed: avatar only */}
        {!showLabel && (
          <Link
            to={profilePath}
            className="sidebar-avatar-link"
          >
            <div className="avatar-placeholder avatar-sm" style={{ width: 32, height: 32, fontSize: '0.75rem' }}>
              {user?.name?.[0]?.toUpperCase()}
            </div>
          </Link>
        )}

        {/* Nav links */}
        <nav className="sidebar-nav">
          {links.map(({ to, icon, label }) => {
            const active = location.pathname === to || location.pathname.startsWith(to + '/');
            return (
              <Link
                key={to}
                to={to}
                title={!showLabel ? label : ''}
                className={[
                  'sidebar-nav-link',
                  active ? 'sidebar-nav-link--active' : '',
                  showLabel ? 'sidebar-nav-link--open' : 'sidebar-nav-link--collapsed',
                ].join(' ')}
              >
                <span className="sidebar-nav-icon">{icon}</span>
                {showLabel && <span className="sidebar-nav-label">{label}</span>}
                {label === 'Messages' && unread > 0 && showLabel && (
                  <span className="badge badge-primary sidebar-unread-badge">
                    {unread}
                  </span>
                )}
                {label === 'Messages' && unread > 0 && !showLabel && (
                  <span className="sidebar-unread-dot" />
                )}
              </Link>
            );
          })}

          {/* Real-Time Notifications Trigger */}
          <button
            type="button"
            onClick={() => setNotifOpen(v => !v)}
            title={!showLabel ? 'Notifications' : ''}
            className={[
              'sidebar-nav-link',
              'sidebar-notif-btn',
              notifOpen ? 'sidebar-nav-link--active' : '',
              showLabel ? 'sidebar-nav-link--open' : 'sidebar-nav-link--collapsed',
            ].join(' ')}
          >
            <span className="sidebar-nav-icon">🔔</span>
            {showLabel && <span className="sidebar-nav-label">Notifications</span>}
            {unreadNotifCount > 0 && showLabel && (
              <span className="badge badge-primary sidebar-unread-badge">
                {unreadNotifCount}
              </span>
            )}
            {unreadNotifCount > 0 && !showLabel && (
              <span className="sidebar-unread-dot" />
            )}
          </button>
        </nav>

        {/* Notifications Drawer */}
        {notifOpen && (
          <div className="sidebar-notif-drawer card">
            <div className="sidebar-notif-header">
              <strong>Notifications</strong>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {unreadNotifCount > 0 && (
                  <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '2px 6px', fontSize: '0.75rem' }} onClick={handleMarkAllNotifsRead}>
                    Mark all read
                  </button>
                )}
                <button type="button" className="btn btn-ghost btn-sm" style={{ padding: '2px 6px' }} onClick={() => setNotifOpen(false)}>✕</button>
              </div>
            </div>
            <div className="sidebar-notif-list">
              {notifications.length === 0 ? (
                <p className="text-muted text-sm" style={{ padding: 16, margin: 0, textAlign: 'center' }}>No notifications yet.</p>
              ) : notifications.slice(0, 20).map(n => (
                <button
                  key={n._id}
                  type="button"
                  onClick={() => handleNotificationClick(n)}
                  className={`sidebar-notif-item${n.isRead ? '' : ' sidebar-notif-item--unread'}`}
                >
                  <div style={{ fontSize: '0.82rem', lineHeight: 1.4 }}>{n.message}</div>
                  <div className="text-faint" style={{ fontSize: '0.7rem', marginTop: 4 }}>
                    {new Date(n.createdAt).toLocaleString()}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Logout */}
        <div className="sidebar-footer">
          <button
            onClick={logout}
            title="Logout"
            className={`sidebar-logout ${showLabel ? 'sidebar-logout--open' : 'sidebar-logout--collapsed'}`}
          >
            <span className="sidebar-logout-icon">🚪</span>
            {showLabel && <span>Logout</span>}
          </button>
        </div>
      </aside>

      {/* Main content offset via CSS variable */}
      <style>{`:root { --sidebar-w: ${effectiveSidebarW}; }`}</style>
    </>
  );
};
