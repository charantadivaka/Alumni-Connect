import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { HubShellContext } from '../../components/layout/HubShellContext';
import JobBoard from './JobBoard';
import MyApplications from './MyApplications';
import MentorshipSessions from './MentorshipSessions';
import MockInterviews from './MockInterviews';
import MyReferrals from './MyReferrals';
import MyResumes from './MyResumes';
import '../../styles/Student/JobsHub.css';

const SECTIONS = [
  { key: 'jobs',         icon: '💼', label: 'Job Board',       Component: JobBoard },
  { key: 'applications', icon: '📋', label: 'My Applications', Component: MyApplications },
  { key: 'mentorship',   icon: '🎓', label: 'Mentorship',      Component: MentorshipSessions },
  { key: 'interviews',   icon: '🎤', label: 'Mock Interviews',  Component: MockInterviews },
  { key: 'referrals',    icon: '🤝', label: 'Referrals',        Component: MyReferrals },
  { key: 'resumes',      icon: '📄', label: 'My Resumes',       Component: MyResumes },
];

const InnerSidebar = ({ active, onChange }) => (
  <nav className="hub-inner-sidebar">
    <div className="hub-inner-sidebar-label">Jobs &amp; Careers</div>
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
  return 'jobs';
};

const JobsHub = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [active, setActive] = useState(() => resolveSection(location.pathname, location.search));

  useEffect(() => {
    setActive(resolveSection(location.pathname, location.search));
  }, [location.pathname, location.search]);

  const handleTabChange = (key) => {
    setActive(key);
    navigate(`/student/jobs-hub/${key}`);
  };

  const ActiveComponent = SECTIONS.find(s => s.key === active)?.Component || JobBoard;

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

export default JobsHub;
