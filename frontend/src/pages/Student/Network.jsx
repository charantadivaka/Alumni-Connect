import { useEffect, useState, useMemo, useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useDebounce } from '../../hooks/useDebounce';
import { Sidebar } from '../../components/layout/Sidebar';
import { matchService } from '../../services/matchService';
import { connectionService } from '../../services/otherServices';
import { useAuth } from '../../context/AuthContext';
import '../../styles/Student/Network.css';

/* ── helpers ─────────────────────────────────────────────────────────── */
const INDUSTRIES = ['', 'Technology', 'Finance', 'Healthcare', 'Education', 'Consulting', 'E-commerce'];
const CURRENT_CAL_YEAR = new Date().getFullYear();
const GRADUATION_YEARS = Array.from({ length: CURRENT_CAL_YEAR + 4 - 1975 + 1 }, (_, i) => CURRENT_CAL_YEAR + 4 - i);
const STUDENT_YEARS = [1, 2, 3, 4, 5];
const PAGE_LIMIT = 24;

const getId = (val) => (val && typeof val === 'object' ? val._id : val);

const getAvailabilityStatus = (status) => {
  if (status === 'Available') return { text: 'Available for Mentorship', color: 'var(--clr-success)', symbol: '🟢' };
  if (status === 'Limited')   return { text: 'Limited Availability',    color: 'var(--clr-warning)', symbol: '🟡' };
  return { text: 'Fully Booked', color: 'var(--clr-danger)', symbol: '🔴' };
};

/* ─────────────────────────────────────────────────────────────────────
   Alumni sub-tab  (existing BrowseAlumni logic, refactored as component)
──────────────────────────────────────────────────────────────────────── */
const AlumniTab = () => {
  const { user } = useAuth();
  const [alumni, setAlumni]           = useState([]);
  const [connections, setConnections] = useState([]);
  const [loading, setLoading]         = useState(true);
  const [collegeName, setCollegeName] = useState('');
  const [noCollege, setNoCollege]     = useState(false);
  const [filters, setFilters]         = useState({ search: '', industry: '', availability: '', skill: '', graduationYear: '' });
  const [sortOption, setSortOption]   = useState('bestMatch');
  const [page, setPage]               = useState(1);
  const [totalPages, setTotalPages]   = useState(1);
  const [total, setTotal]             = useState(0);

  const debouncedSearch       = useDebounce(filters.search, 500);
  const debouncedIndustry     = filters.industry;
  const debouncedAvailability = filters.availability;
  const debouncedSkill        = useDebounce(filters.skill, 500);
  const debouncedGradYear     = filters.graduationYear;

  const updateFilter = (key, value) => {
    setFilters(p => ({ ...p, [key]: value }));
    setPage(1);
  };

  const load = useCallback(async () => {
    setLoading(true);
    const queryFilters = {
      search: debouncedSearch,
      industry: debouncedIndustry,
      availability: debouncedAvailability,
      skill: debouncedSkill,
      graduationYear: debouncedGradYear,
      sort: sortOption,
      page,
      limit: PAGE_LIMIT,
    };
    try {
      const matchPromise = user.role === 'alumni'
        ? matchService.getDirectory(queryFilters)
        : matchService.getMatches(queryFilters);

      // Run independently so a connections error doesn't kill the alumni search
      const [result, conns] = await Promise.all([
        matchPromise,
        connectionService.getMy().catch(e => { console.warn('Connections fetch failed:', e.message); return []; }),
      ]);

      if (result && typeof result === 'object' && 'alumni' in result) {
        setAlumni(result.alumni || []);
        setCollegeName(result.collegeName || '');
        setNoCollege(result.noCollege || false);
        setTotal(result.total ?? (result.alumni || []).length);
        setTotalPages(Math.max(1, result.totalPages || 1));
      } else {
        const list = Array.isArray(result) ? result : [];
        setAlumni(list);
        setTotal(list.length);
        setTotalPages(1);
      }
      setConnections(conns);
    } catch (err) {
      console.error('[Network] Failed to load alumni:', err);
      setAlumni([]);
      setTotal(0);
      setTotalPages(1);
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, debouncedIndustry, debouncedAvailability, debouncedSkill, debouncedGradYear, sortOption, page, user.role]);

  useEffect(() => { load(); }, [load]);

  const maxMentorships = useMemo(() => {
    if (alumni.length === 0) return 0;
    return Math.max(...alumni.map(a => a.mentorshipsCount || 0));
  }, [alumni]);

  const sortedAlumni = useMemo(() => {
    const sorted = [...alumni];
    switch (sortOption) {
      case 'bestMatch':     sorted.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));      break;
      case 'mostActive':    sorted.sort((a, b) => (b.studentsHelped || 0) - (a.studentsHelped || 0)); break;
      case 'mostMentored':  sorted.sort((a, b) => (b.mentorshipsCount || 0) - (a.mentorshipsCount || 0)); break;
      case 'recentlyJoined':sorted.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));  break;
      default: break;
    }
    return sorted;
  }, [alumni, sortOption]);

  const handleConnect = async (id) => {
    try {
      const created = await connectionService.request(id);
      setConnections(prev => [...prev, created || { sender: { _id: user._id }, receiver: { _id: id }, status: 'Pending' }]);
    } catch (err) {
      alert(err.message || 'Failed to send request.');
    }
  };

  const handleRespond = async (connId, action) => {
    try {
      await connectionService.respond(connId, { status: action });
      if (action === 'Accepted') {
        setConnections(prev => prev.map(c => c._id === connId ? { ...c, status: 'Accepted' } : c));
      } else {
        setConnections(prev => prev.filter(c => c._id !== connId));
      }
    } catch (err) {
      alert(err.message || 'Failed to respond.');
    }
  };

  const handleRemoveConnection = async (connId, name) => {
    if (!window.confirm(`Are you sure you want to remove ${name || 'this person'} from your network?`)) return;
    try {
      await connectionService.remove(connId);
      setConnections(prev => prev.filter(c => c._id !== connId));
    } catch (err) {
      alert(err.message || 'Failed to remove connection.');
    }
  };

  return (
    <div>
      {/* No college warning */}
      {noCollege && !loading && (
        <div style={{
          background: 'rgba(251,191,36,0.1)', border: '1.5px solid rgba(251,191,36,0.4)',
          borderRadius: 'var(--r-lg)', padding: '20px 24px', marginBottom: 'var(--sp-lg)',
          display: 'flex', alignItems: 'flex-start', gap: 16,
        }}>
          <span style={{ fontSize: '2rem' }}>🏛️</span>
          <div>
            <div style={{ fontWeight: 700, fontSize: '1rem', marginBottom: 4 }}>Your college isn't set yet</div>
            <div style={{ fontSize: '0.875rem', color: 'var(--clr-text-muted)', marginBottom: 12 }}>
              AlumniConnect shows alumni only from your college. Update your profile first.
            </div>
            <Link to={`/${user.role}/profile`} className="btn btn-primary btn-sm">Update My Profile →</Link>
          </div>
        </div>
      )}

      {/* Filters */}
      {!noCollege && (
        <div className="card" style={{ marginBottom: 'var(--sp-lg)', display: 'flex', gap: 'var(--sp-md)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ flex: '1 1 180px' }}>
            <label className="form-label">Search</label>
            <input className="form-input" placeholder="Name, company, role…" value={filters.search}
              onChange={e => updateFilter('search', e.target.value)} />
          </div>
          <div className="form-group" style={{ flex: '1 1 140px' }}>
            <label className="form-label">Industry</label>
            <select className="form-input" value={filters.industry} onChange={e => updateFilter('industry', e.target.value)}>
              {INDUSTRIES.map(i => <option key={i} value={i}>{i || 'All Industries'}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ flex: '1 1 130px' }}>
            <label className="form-label">Pass-Out Year</label>
            <select className="form-input" value={filters.graduationYear} onChange={e => updateFilter('graduationYear', e.target.value)}>
              <option value="">All Years</option>
              {GRADUATION_YEARS.map(yr => <option key={yr} value={yr}>{yr}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ flex: '1 1 130px' }}>
            <label className="form-label">Availability</label>
            <select className="form-input" value={filters.availability} onChange={e => updateFilter('availability', e.target.value)}>
              <option value="">All</option>
              <option value="true">Available for Mentorship</option>
            </select>
          </div>
          <div className="form-group" style={{ flex: '1 1 120px' }}>
            <label className="form-label">Skill</label>
            <input className="form-input" placeholder="e.g. React" value={filters.skill}
              onChange={e => updateFilter('skill', e.target.value)} />
          </div>
          <div className="form-group" style={{ flex: '1 1 130px' }}>
            <label className="form-label">Sort By</label>
            <select className="form-input" value={sortOption} onChange={e => { setSortOption(e.target.value); setPage(1); }}>
              <option value="bestMatch">Best Match</option>
              <option value="mostActive">Most Active</option>
              <option value="mostMentored">Most Mentored</option>
              <option value="recentlyJoined">Recently Joined</option>
            </select>
          </div>
        </div>
      )}

      {loading ? (
        <div className="loading-center"><div className="spinner" /></div>
      ) : noCollege ? null : sortedAlumni.length === 0 ? (
        <div className="empty-state card">
          <div className="empty-icon">🔍</div>
          <h3>No alumni found</h3>
          <p>No verified alumni match your current filters.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 'var(--sp-lg)' }}>
          {sortedAlumni.map(a => {
            const exp = a.yearsOfExperience || 0;
            const isTopMentor = maxMentorships > 0 && a.mentorshipsCount === maxMentorships;
            const avail = getAvailabilityStatus(a.mentorshipAvailability || 'Available');
            const conn = connections.find(c =>
              (getId(c.sender) === user._id && getId(c.receiver) === a._id) ||
              (getId(c.receiver) === user._id && getId(c.sender) === a._id)
            );
            const connStatus = conn ? conn.status : 'None';
            const isIncomingPending = connStatus === 'Pending' && getId(conn.receiver) === user._id;

            return (
              <div key={a._id} className="card slide-up" style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: '24px 20px', position: 'relative' }}>
                {isTopMentor && (
                  <div style={{ position: 'absolute', top: -10, right: 20, background: 'linear-gradient(45deg,#ffd700,#ff8c00)', color: '#fff', padding: '4px 12px', borderRadius: 20, fontSize: '0.75rem', fontWeight: 800 }}>
                    🏆 Top Mentor
                  </div>
                )}
                <div style={{ display: 'flex', gap: 'var(--sp-md)', alignItems: 'flex-start', marginBottom: 'var(--sp-md)' }}>
                  <div className="avatar-placeholder avatar-md" style={{ width: 60, height: 60, fontSize: '1.5rem', flexShrink: 0, overflow: 'hidden' }}>
                    {a.profilePicture
                      ? <img src={a.profilePicture} alt={a.name} style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', display: 'block' }} />
                      : a.name?.[0]?.toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: '1.05rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--clr-text-muted)' }}>{a.designation} @ {a.company}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--clr-text-faint)' }}>{a.department} · {a.graduationYear}</div>
                    <div style={{ fontSize: '0.75rem', marginTop: 4, fontWeight: 600, color: 'var(--clr-primary)' }}>
                      {exp > 0 ? `${exp} Years Experience` : 'Entry Level'}
                    </div>
                  </div>
                </div>
                {a.matchScore > 0 && (
                  <div className="match-score" style={{ marginBottom: 'var(--sp-sm)', alignSelf: 'flex-start' }}>⚡ {a.matchScore} match pts</div>
                )}
                {a.bio && <p style={{ fontSize: '0.85rem', marginBottom: 'var(--sp-md)', flex: 1, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{a.bio}</p>}
                {!a.bio && <div style={{ flex: 1 }} />}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 'var(--sp-md)' }}>
                  {(a.skills || []).slice(0, 4).map(s => <span key={s} className="tag" style={{ fontSize: '0.7rem', padding: '2px 8px' }}>{s}</span>)}
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderTop: '1px solid var(--clr-border)', borderBottom: '1px solid var(--clr-border)', marginBottom: 'var(--sp-md)' }}>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: '1rem', fontWeight: 700 }}>{a.mentorshipsCount || 0}</div>
                    <div style={{ fontSize: '0.65rem', color: 'var(--clr-text-faint)', textTransform: 'uppercase' }}>Mentorships</div>
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: '1rem', fontWeight: 700 }}>{a.studentsHelped || 0}</div>
                    <div style={{ fontSize: '0.65rem', color: 'var(--clr-text-faint)', textTransform: 'uppercase' }}>Students</div>
                  </div>
                </div>
                <div style={{ fontSize: '0.8rem', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 'var(--sp-md)' }}>
                  <span>{avail.symbol}</span>
                  <span style={{ color: avail.color }}>{avail.text}</span>
                </div>
                <div style={{ display: 'flex', gap: 10, marginTop: 'auto' }}>
                  <Link to={`/${user.role}/alumni/${a._id}`} className="btn btn-outline btn-sm" style={{ flex: 1, textAlign: 'center' }}>Profile</Link>
                  {connStatus === 'None'     && <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => handleConnect(a._id)}>Connect</button>}
                  {isIncomingPending && (
                    <div style={{ flex: 1, display: 'flex', gap: 6 }}>
                      <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => handleRespond(conn._id, 'Accepted')}>Accept</button>
                      <button className="btn btn-ghost btn-sm" style={{ color: 'var(--clr-danger)' }} onClick={() => handleRespond(conn._id, 'Rejected')}>Decline</button>
                    </div>
                  )}
                  {connStatus === 'Pending' && !isIncomingPending && <button className="btn btn-primary btn-sm" style={{ flex: 1, opacity: 0.7 }} disabled>Request Sent</button>}
                  {connStatus === 'Accepted' && (
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span className="badge badge-success" style={{ width: '100%', justifyContent: 'center', fontSize: '0.8rem' }}>✓ Connected</span>
                      <button 
                        className="btn btn-ghost btn-xs" 
                        style={{ color: 'var(--clr-danger)', fontSize: '0.75rem', padding: '2px 4px', border: 'none', background: 'transparent' }} 
                        onClick={() => handleRemoveConnection(conn._id, a.name)}
                      >
                        Remove Connection
                      </button>
                    </div>
                  )}
                  {connStatus === 'Rejected' && <button className="btn btn-ghost btn-sm" style={{ flex: 1, color: 'var(--clr-danger)' }} disabled>Rejected</button>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !noCollege && sortedAlumni.length > 0 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'var(--sp-lg)', flexWrap: 'wrap', gap: 12 }}>
          <span style={{ fontSize: '0.85rem', color: 'var(--clr-text-muted)' }}>
            Showing page {page} of {totalPages} ({total} {total === 1 ? 'alumnus' : 'alumni'} in {collegeName || 'your college'})
          </span>
          {totalPages > 1 && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>← Previous</button>
              <button className="btn btn-outline btn-sm" disabled={page >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>Next →</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ─────────────────────────────────────────────────────────────────────
   Students sub-tab
──────────────────────────────────────────────────────────────────────── */
const StudentsTab = () => {
  const { user } = useAuth();
  const [students, setStudents]       = useState([]);
  const [connections, setConnections] = useState([]);
  const [loading, setLoading]         = useState(true);
  const [search, setSearch]           = useState('');
  const [skillFilter, setSkillFilter] = useState('');
  const [yearFilter, setYearFilter]   = useState('');
  const [page, setPage]               = useState(1);
  const [totalPages, setTotalPages]   = useState(1);
  const [total, setTotal]             = useState(0);
  const [noCollege, setNoCollege]     = useState(false);
  const [collegeName, setCollegeName] = useState('');

  const debouncedSearch = useDebounce(search, 350);
  const debouncedSkill  = useDebounce(skillFilter, 350);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    try {
      const [studentsRes, conns] = await Promise.all([
        connectionService.getStudents({
          search: debouncedSearch,
          skill: debouncedSkill,
          currentYear: yearFilter,
          page,
          limit: PAGE_LIMIT,
        }),
        connectionService.getMy().catch(() => []),
      ]);
      const list = studentsRes.students || (Array.isArray(studentsRes) ? studentsRes : []);
      setStudents(list);
      setCollegeName(studentsRes.collegeName || '');
      setNoCollege(studentsRes.noCollege || false);
      setTotal(studentsRes.total ?? list.length);
      setTotalPages(Math.max(1, studentsRes.totalPages || 1));
      setConnections(conns);
    } catch {
      setStudents([]);
      setTotal(0);
      setTotalPages(1);
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, debouncedSkill, yearFilter, page]);

  useEffect(() => { loadStudents(); }, [loadStudents]);

  const handleConnect = async (id) => {
    try {
      const created = await connectionService.request(id);
      setConnections(prev => [...prev, created || { sender: { _id: user._id }, receiver: { _id: id }, status: 'Pending' }]);
    } catch (err) {
      alert(err.message || 'Failed to send request.');
    }
  };

  const handleRespond = async (connId, action) => {
    try {
      await connectionService.respond(connId, { status: action });
      if (action === 'Accepted') {
        setConnections(prev => prev.map(c => c._id === connId ? { ...c, status: 'Accepted' } : c));
      } else {
        setConnections(prev => prev.filter(c => c._id !== connId));
      }
    } catch (err) {
      alert(err.message || 'Failed to respond.');
    }
  };

  const handleRemoveConnection = async (connId, name) => {
    if (!window.confirm(`Are you sure you want to remove ${name || 'this person'} from your network?`)) return;
    try {
      await connectionService.remove(connId);
      setConnections(prev => prev.filter(c => c._id !== connId));
    } catch (err) {
      alert(err.message || 'Failed to remove connection.');
    }
  };

  if (loading) return <div className="loading-center"><div className="spinner" /></div>;

  if (noCollege) return (
    <div style={{
      background: 'rgba(251,191,36,0.1)', border: '1.5px solid rgba(251,191,36,0.4)',
      borderRadius: 'var(--r-lg)', padding: '20px 24px',
      display: 'flex', alignItems: 'flex-start', gap: 16,
    }}>
      <span style={{ fontSize: '2rem' }}>🏛️</span>
      <div>
        <div style={{ fontWeight: 700, fontSize: '1rem', marginBottom: 4 }}>Your college isn't set yet</div>
        <div style={{ fontSize: '0.875rem', color: 'var(--clr-text-muted)', marginBottom: 12 }}>
          Update your profile to see fellow students from your college.
        </div>
        <Link to={`/${user.role}/profile`} className="btn btn-primary btn-sm">Update My Profile →</Link>
      </div>
    </div>
  );

  return (
    <div>
      {/* Filters */}
      <div className="card" style={{ marginBottom: 'var(--sp-lg)', display: 'flex', gap: 'var(--sp-md)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="form-group" style={{ flex: '1 1 200px' }}>
          <label className="form-label">Search</label>
          <input
            className="form-input"
            placeholder="Name or department…"
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <div className="form-group" style={{ flex: '1 1 130px' }}>
          <label className="form-label">Current Year</label>
          <select
            className="form-input"
            value={yearFilter}
            onChange={e => { setYearFilter(e.target.value); setPage(1); }}
          >
            <option value="">All Years</option>
            {STUDENT_YEARS.map(y => <option key={y} value={y}>Year {y}</option>)}
          </select>
        </div>
        <div className="form-group" style={{ flex: '1 1 140px' }}>
          <label className="form-label">Skill</label>
          <input
            className="form-input"
            placeholder="e.g. React"
            value={skillFilter}
            onChange={e => { setSkillFilter(e.target.value); setPage(1); }}
          />
        </div>
      </div>

      {students.length === 0 ? (
        <div className="empty-state card">
          <div className="empty-icon">🎓</div>
          <h3>No students found</h3>
          <p>No students from {collegeName || 'your college'} match your search.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 'var(--sp-lg)' }}>
          {students.map(s => {
            if (s._id === user?._id) return null; // skip self
            const conn = connections.find(c =>
              (getId(c.sender) === user._id && getId(c.receiver) === s._id) ||
              (getId(c.receiver) === user._id && getId(c.sender) === s._id)
            );
            const connStatus = conn ? conn.status : 'None';
            const isIncomingPending = connStatus === 'Pending' && getId(conn.receiver) === user._id;

            return (
              <div key={s._id} className="card slide-up" style={{ display: 'flex', flexDirection: 'column', padding: '20px', gap: 12 }}>
                {/* Header */}
                <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
                  <div className="avatar-placeholder avatar-md" style={{ width: 56, height: 56, fontSize: '1.4rem', flexShrink: 0 }}>
                    {s.profilePicture
                      ? <img src={s.profilePicture} alt={s.name} style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', display: 'block' }} />
                      : s.name?.[0]?.toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: '1rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--clr-text-muted)' }}>{s.department}</div>
                    {s.currentYear && <div style={{ fontSize: '0.75rem', color: 'var(--clr-text-faint)' }}>Year {s.currentYear}</div>}
                    {s.collegeRollNumber && <div style={{ fontSize: '0.7rem', color: 'var(--clr-text-faint)' }}>Roll: {s.collegeRollNumber}</div>}
                  </div>
                </div>

                {/* Skills */}
                {s.skills?.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {s.skills.slice(0, 4).map(sk => (
                      <span key={sk} className="tag" style={{ fontSize: '0.7rem', padding: '2px 8px' }}>{sk}</span>
                    ))}
                  </div>
                )}

                {/* Bio */}
                {s.bio && (
                  <p style={{ fontSize: '0.82rem', margin: 0, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {s.bio}
                  </p>
                )}

                {/* Action */}
                <div style={{ display: 'flex', gap: 10, marginTop: 'auto' }}>
                  <Link
                    to={`/${user.role}/student/${s._id}`}
                    className="btn btn-outline btn-sm"
                    style={{ flex: 1, textAlign: 'center' }}
                  >Profile</Link>
                  {connStatus === 'None'     && <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => handleConnect(s._id)}>Connect</button>}
                  {isIncomingPending && (
                    <div style={{ flex: 1, display: 'flex', gap: 6 }}>
                      <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => handleRespond(conn._id, 'Accepted')}>Accept</button>
                      <button className="btn btn-ghost btn-sm" style={{ color: 'var(--clr-danger)' }} onClick={() => handleRespond(conn._id, 'Rejected')}>Decline</button>
                    </div>
                  )}
                  {connStatus === 'Pending' && !isIncomingPending && <button className="btn btn-primary btn-sm" style={{ flex: 1, opacity: 0.7 }} disabled>Request Sent</button>}
                  {connStatus === 'Accepted' && (
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span className="badge badge-success" style={{ width: '100%', justifyContent: 'center', fontSize: '0.8rem', padding: '8px' }}>✓ Connected</span>
                      <button 
                        className="btn btn-ghost btn-xs" 
                        style={{ color: 'var(--clr-danger)', fontSize: '0.75rem', padding: '2px 4px', border: 'none', background: 'transparent' }} 
                        onClick={() => handleRemoveConnection(conn._id, s.name)}
                      >
                        Remove Connection
                      </button>
                    </div>
                  )}
                  {connStatus === 'Rejected' && <button className="btn btn-ghost btn-sm" style={{ flex: 1, color: 'var(--clr-danger)' }} disabled>Rejected</button>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !noCollege && students.length > 0 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'var(--sp-lg)', flexWrap: 'wrap', gap: 12 }}>
          <span style={{ fontSize: '0.85rem', color: 'var(--clr-text-muted)' }}>
            Showing page {page} of {totalPages} ({total} {total === 1 ? 'student' : 'students'} in {collegeName || 'your college'})
          </span>
          {totalPages > 1 && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>← Previous</button>
              <button className="btn btn-outline btn-sm" disabled={page >= totalPages} onClick={() => setPage(p => Math.min(totalPages, p + 1))}>Next →</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ─────────────────────────────────────────────────────────────────────
   Main Network page
──────────────────────────────────────────────────────────────────────── */
const Network = () => {
  const location = useLocation();
  const [activeTab, setActiveTab] = useState(() => {
    const tab = new URLSearchParams(location.search).get('tab');
    return tab === 'students' ? 'students' : 'alumni';
  });

  useEffect(() => {
    const tab = new URLSearchParams(location.search).get('tab');
    if (tab === 'students' || tab === 'alumni') {
      setActiveTab(tab);
    }
  }, [location.search]);

  const tabs = [
    { key: 'alumni',   label: '🎓 Alumni',   desc: 'Find verified alumni from your college' },
    { key: 'students', label: '🎒 Students', desc: 'Find fellow students from your college' },
  ];

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>Network</h1>
          <p>Discover and connect with people from your college community.</p>
        </div>

        {/* Tab switcher */}
        <div style={{ display: 'flex', gap: 12, marginBottom: 28 }}>
          {tabs.map(t => (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key)}
              style={{
                padding: '10px 22px', borderRadius: 'var(--r-md)',
                border: '1px solid var(--clr-border)',
                background: activeTab === t.key ? 'var(--grad-primary)' : 'var(--clr-bg-elevated)',
                color: activeTab === t.key ? '#fff' : 'var(--clr-text-muted)',
                fontWeight: 600, fontSize: '0.9rem', cursor: 'pointer',
                transition: 'all 0.2s',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Tab description */}
        <p style={{ marginBottom: 20, color: 'var(--clr-text-muted)', fontSize: '0.9rem' }}>
          {tabs.find(t => t.key === activeTab)?.desc}
        </p>

        {activeTab === 'alumni'   && <AlumniTab />}
        {activeTab === 'students' && <StudentsTab />}
      </main>
    </div>
  );
};

export default Network;
