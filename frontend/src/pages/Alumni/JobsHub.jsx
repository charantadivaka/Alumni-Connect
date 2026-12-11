import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { HubShellContext } from '../../components/layout/HubShellContext';
import ManageJobs from './ManageJobs';
import ManageApplications from './ManageApplications';
import MentorshipRequests from './MentorshipRequests';
import ManageSlots from './ManageSlots';
import InterviewRequests from './InterviewRequests';
import ManageReferrals from './ManageReferrals';
import '../../styles/Alumni/JobsHub.css';

const SECTIONS = [
  { key: 'manage-jobs',  icon: '💼', label: 'Manage Jobs',  Component: ManageJobs },
  { key: 'applications', icon: '📋', label: 'Applications', Component: ManageApplications },
  { key: 'mentorship',   icon: '🎓', label: 'Mentorship',   Component: MentorshipRequests },
  { key: 'slots',        icon: '📅', label: 'My Slots',     Component: ManageSlots },
  { key: 'interviews',   icon: '🎤', label: 'Interviews',   Component: InterviewRequests },
  { key: 'referrals',    icon: '🤝', label: 'Referrals',    Component: ManageReferrals },
];

const InnerSidebar = ({ active, onChange }) => (
  <nav className="hub-inner-sidebar">
    <div className="hub-inner-sidebar-label">Job Hub</div>
    {SECTIONS.map(s => (
      <button
        key={s.key}
        onClick={() => onChange(s.key)}
        className={`hub-nav-btn ${active === s.key ? 'hub-nav-btn--active' : ''}`}
      >
        <span>{s.icon}</span><span>{s.label}</span>
      </button>
    ))}
  </nav>
);

const VALID_KEYS = new Set(SECTIONS.map(s => s.key));

const resolveSection = (pathname, search) => {
  const pathLast = pathname.split('/').pop();
  if (VALID_KEYS.has(pathLast)) return pathLast;
  const tab = new URLSearchParams(search).get('tab');
  if (tab && VALID_KEYS.has(tab)) return tab;
  return 'manage-jobs';
};

const AlumniJobsHub = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [active, setActive] = useState(() => resolveSection(location.pathname, location.search));

  useEffect(() => {
    setActive(resolveSection(location.pathname, location.search));
  }, [location.pathname, location.search]);

  const handleTabChange = (key) => {
    setActive(key);
    navigate(`/alumni/jobs-hub/${key}`);
  };

  const ActiveComponent = SECTIONS.find(s => s.key === active)?.Component || ManageJobs;

  return (
    <div className="hub-layout">
      <Sidebar />
      <div className="hub-body">
        <InnerSidebar active={active} onChange={handleTabChange} />
        <div className="hub-content hub-content-wrapper">
          <style>{`
            .hub-content-wrapper .dashboard-layout { display: block !important; }
            .hub-content-wrapper .dashboard-main { margin-left: 0 !important; }
          `}</style>
          <HubShellContext.Provider value={true}>
            <ActiveComponent />
          </HubShellContext.Provider>
        </div>
      </div>
    </div>
  );
};

export default AlumniJobsHub;
