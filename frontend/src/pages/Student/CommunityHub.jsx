import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from '../../components/layout/Sidebar';
import { HubShellContext } from '../../components/layout/HubShellContext';
import StudentEvents from './Events';
import StudentForum from './Forum';
import StudentStories from './Stories';
import '../../styles/Student/CommunityHub.css';

const SECTIONS = [
  { key: 'events',  icon: '📅', label: 'Events',  Component: StudentEvents },
  { key: 'forum',   icon: '🗣️', label: 'Forum',   Component: StudentForum },
  { key: 'stories', icon: '✨', label: 'Stories',  Component: StudentStories },
];

const InnerSidebar = ({ active, onChange }) => (
  <nav className="hub-inner-sidebar">
    <div className="hub-inner-sidebar-label">Community</div>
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

const VALID_TABS = new Set(SECTIONS.map(s => s.key));

const resolveTab = (search) => {
  const tab = new URLSearchParams(search).get('tab');
  return tab && VALID_TABS.has(tab) ? tab : 'events';
};

const CommunityHub = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [active, setActive] = useState(() => resolveTab(location.search));

  useEffect(() => {
    setActive(resolveTab(location.search));
  }, [location.search]);

  const handleTabChange = (key) => {
    setActive(key);
    navigate(`/student/community?tab=${key}`);
  };

  const ActiveComponent = SECTIONS.find(s => s.key === active)?.Component || StudentEvents;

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

export default CommunityHub;
