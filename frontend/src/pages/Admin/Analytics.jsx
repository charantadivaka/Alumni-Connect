import { useState, useEffect, useMemo, useRef } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { Sidebar } from '../../components/layout/Sidebar';
import { adminService } from '../../services/adminService';
import '../../styles/Admin/Analytics.css';

const GROWTH_RANGES = [7, 30, 90];
const VERIFICATION_COLORS = ['#22d3a3', '#fbbf24', '#f87171'];
const JOB_TYPE_COLORS = ['#6c63ff', '#00d4ff', '#22d3a3', '#ff6b9d', '#fbbf24'];

const TOOLTIP_STYLE = {
  backgroundColor: 'var(--clr-bg-card)',
  border: '1px solid var(--clr-border)',
  borderRadius: '8px',
  color: 'var(--clr-text)',
  fontSize: '0.85rem',
};

const formatDateTick = (isoDate) => {
  if (!isoDate || typeof isoDate !== 'string') return isoDate;
  const parts = isoDate.split('-');
  return parts.length === 3 ? `${parts[1]}/${parts[2]}` : isoDate;
};

const Analytics = () => {
  const [stats, setStats] = useState(null);
  const [charts, setCharts] = useState(null);
  const [growth, setGrowth] = useState([]);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [growthLoading, setGrowthLoading] = useState(false);
  const rangeReqIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    const fetchInitial = async () => {
      try {
        setError('');
        const [analyticsData, chartsData, growthData] = await Promise.all([
          adminService.getAnalytics(),
          adminService.getAnalyticsCharts().catch(() => null),
          adminService.getGrowth(30).catch(() => []),
        ]);
        if (!active) return;
        setStats(analyticsData);
        setCharts(chartsData);
        setGrowth(Array.isArray(growthData) ? growthData : []);
      } catch (err) {
        console.error(err);
        if (active) setError(err.message || 'Failed to load analytics.');
      } finally {
        if (active) setLoading(false);
      }
    };
    fetchInitial();
    return () => { active = false; };
  }, []);

  const handleRangeChange = async (nextDays) => {
    if (nextDays === days) return;
    setDays(nextDays);
    setGrowthLoading(true);
    const reqId = ++rangeReqIdRef.current;
    try {
      const data = await adminService.getGrowth(nextDays);
      if (rangeReqIdRef.current === reqId) {
        setGrowth(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      if (rangeReqIdRef.current === reqId) {
        setGrowthLoading(false);
      }
    }
  };

  const pipelineData = useMemo(() => {
    if (!charts) return [];
    const stages = ['Pending', 'Accepted', 'Completed', 'Rejected', 'Cancelled'];
    const mMap = new Map((charts.mentorshipFunnel || []).map((x) => [x.stage, x.count]));
    const iMap = new Map((charts.interviewFunnel || []).map((x) => [x.stage, x.count]));
    return stages.map((stage) => ({
      stage,
      Mentorships: mMap.get(stage) || 0,
      Interviews: iMap.get(stage) || 0,
    }));
  }, [charts]);

  const verificationData = useMemo(
    () => (charts?.verificationBreakdown || []).filter((d) => d.value > 0),
    [charts]
  );

  const jobTypesData = charts?.jobTypes || [];

  return (
    <div className="dashboard-layout">
      <Sidebar />
      <main className="dashboard-main fade-in">
        <div className="page-header">
          <h1>Platform Analytics</h1>
          <p>Detailed insights into user engagement and platform activity</p>
        </div>

        {error && <div className="card" style={{ color: 'var(--clr-danger)', marginBottom: 16 }}>{error}</div>}

        {loading ? (
          <div className="loading-state"><span className="spinner" /> Loading...</div>
        ) : stats ? (
          <>
            <h3 className="analytics-section-title">Engagement &amp; Networking</h3>
            <div className="grid-3 analytics-grid">
              {[
                { emoji: '🤝', value: stats.totalMentorships,         label: 'Mentorships Initiated' },
                { emoji: '🎓', value: stats.mentorshipsCompleted || 0, label: 'Mentorships Completed' },
                { emoji: '🔥', value: stats.activeMentorships || 0,   label: 'Active Mentorships' },
                { emoji: '🎙️', value: stats.totalMockInterviews || 0, label: 'Mock Interviews Scheduled' },
                { emoji: '✅', value: stats.mockInterviewsCompleted || 0, label: 'Mock Interviews Completed' },
                { emoji: '🔗', value: stats.connectionsCreated || 0,  label: 'Connections Created' },
                { emoji: '💬', value: stats.totalForums,              label: 'Forum Discussions' },
              ].map(({ emoji, value, label }) => (
                <div key={label} className="card analytics-card-primary">
                  <div className="analytics-card-emoji">{emoji}</div>
                  <h2 className="analytics-card-stat">{value}</h2>
                  <p className="text-muted">{label}</p>
                </div>
              ))}
            </div>

            <h3 className="analytics-section-title">Career &amp; Opportunities</h3>
            <div className="grid-3 analytics-grid">
              {[
                { emoji: '💼', value: stats.totalJobs,                  label: 'Active Job Postings' },
                { emoji: '📅', value: stats.jobsPostedThisMonth || 0,   label: 'Jobs Posted This Month' },
                { emoji: '📄', value: stats.totalJobApplications || 0,  label: 'Applications Submitted' },
                { emoji: '📊', value: stats.averageApplicationsPerJob || 0, label: 'Average Applications Per Job' },
                { emoji: '📨', value: stats.referralsCompleted || 0,    label: 'Referrals Completed' },
                { emoji: '🏆', value: stats.totalStories,               label: 'Success Stories Published' },
              ].map(({ emoji, value, label }) => (
                <div key={label} className="card analytics-card-success">
                  <div className="analytics-card-emoji">{emoji}</div>
                  <h2 className="analytics-card-stat">{value}</h2>
                  <p className="text-muted">{label}</p>
                </div>
              ))}
            </div>

            <h3 className="analytics-section-title">Visual Trends &amp; Breakdown</h3>
            <div className="analytics-charts-grid">
              {/* User Growth AreaChart */}
              <div className="card analytics-chart-card analytics-chart-card--wide">
                <div className="analytics-chart-header">
                  <div>
                    <h4 className="analytics-chart-title">User Registrations Over Time</h4>
                    <p className="text-muted text-sm" style={{ margin: 0 }}>
                      Daily student and alumni sign-ups (last {days} days)
                    </p>
                  </div>
                  <div className="analytics-range-tabs" role="group" aria-label="Growth timeframe">
                    {GROWTH_RANGES.map((range) => (
                      <button
                        key={range}
                        type="button"
                        className={`btn btn-sm ${days === range ? 'btn-primary' : 'btn-ghost'}`}
                        onClick={() => handleRangeChange(range)}
                        disabled={growthLoading}
                      >
                        {range}d
                      </button>
                    ))}
                  </div>
                </div>
                <div className="analytics-chart-body">
                  {growth.length > 0 ? (
                    <ResponsiveContainer width="100%" height={280}>
                      <AreaChart data={growth} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <defs>
                          <linearGradient id="gradStudents" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#6c63ff" stopOpacity={0.45} />
                            <stop offset="95%" stopColor="#6c63ff" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="gradAlumni" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#22d3a3" stopOpacity={0.45} />
                            <stop offset="95%" stopColor="#22d3a3" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--clr-border)" />
                        <XAxis
                          dataKey="date"
                          tickFormatter={formatDateTick}
                          stroke="var(--clr-text-muted)"
                          fontSize={12}
                        />
                        <YAxis allowDecimals={false} stroke="var(--clr-text-muted)" fontSize={12} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Legend />
                        <Area
                          type="monotone"
                          dataKey="students"
                          name="Students"
                          stroke="#6c63ff"
                          strokeWidth={2}
                          fill="url(#gradStudents)"
                        />
                        <Area
                          type="monotone"
                          dataKey="alumni"
                          name="Alumni"
                          stroke="#22d3a3"
                          strokeWidth={2}
                          fill="url(#gradAlumni)"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="analytics-chart-empty">No registration data available.</div>
                  )}
                </div>
              </div>

              {/* Mentorship & Interview Pipeline BarChart */}
              <div className="card analytics-chart-card">
                <div className="analytics-chart-header">
                  <h4 className="analytics-chart-title">Mentorship &amp; Interview Pipeline</h4>
                </div>
                <div className="analytics-chart-body">
                  {pipelineData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={280}>
                      <BarChart data={pipelineData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--clr-border)" />
                        <XAxis dataKey="stage" stroke="var(--clr-text-muted)" fontSize={12} />
                        <YAxis allowDecimals={false} stroke="var(--clr-text-muted)" fontSize={12} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Legend />
                        <Bar dataKey="Mentorships" fill="#6c63ff" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="Interviews" fill="#00d4ff" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="analytics-chart-empty">No session pipeline data available.</div>
                  )}
                </div>
              </div>

              {/* Alumni Verification Donut Chart */}
              <div className="card analytics-chart-card">
                <div className="analytics-chart-header">
                  <h4 className="analytics-chart-title">Alumni Verification Status</h4>
                </div>
                <div className="analytics-chart-body">
                  {verificationData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={280}>
                      <PieChart>
                        <Pie
                          data={verificationData}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={55}
                          outerRadius={90}
                          paddingAngle={3}
                        >
                          {verificationData.map((entry, idx) => (
                            <Cell
                              key={entry.name}
                              fill={VERIFICATION_COLORS[idx % VERIFICATION_COLORS.length]}
                            />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="analytics-chart-empty">No alumni verification data available.</div>
                  )}
                </div>
              </div>

              {/* Active Job Types Distribution */}
              <div className="card analytics-chart-card analytics-chart-card--wide">
                <div className="analytics-chart-header">
                  <h4 className="analytics-chart-title">Active Job Postings by Type</h4>
                </div>
                <div className="analytics-chart-body">
                  {jobTypesData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={260}>
                      <BarChart data={jobTypesData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--clr-border)" />
                        <XAxis dataKey="name" stroke="var(--clr-text-muted)" fontSize={12} />
                        <YAxis allowDecimals={false} stroke="var(--clr-text-muted)" fontSize={12} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Bar dataKey="value" name="Active Jobs" radius={[6, 6, 0, 0]}>
                          {jobTypesData.map((entry, idx) => (
                            <Cell key={entry.name} fill={JOB_TYPE_COLORS[idx % JOB_TYPE_COLORS.length]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="analytics-chart-empty">No active job postings to display.</div>
                  )}
                </div>
              </div>
            </div>

            <h3 className="analytics-section-title">Growth Metrics</h3>
            <div className="grid-2">
              <div className="card analytics-growth-card">
                <div>
                  <h4 className="analytics-growth-label">Recent User Registrations (Last 7 Days)</h4>
                  <h2 className="analytics-growth-value">+{stats.recentRegistrations || 0}</h2>
                </div>
                <div className="analytics-growth-icon">📈</div>
              </div>
              <div className="card analytics-growth-card">
                <div>
                  <h4 className="analytics-growth-label">Pending Alumni Verifications</h4>
                  <h2 className="analytics-card-stat" style={{ color: stats.pendingVerifications > 0 ? 'var(--clr-danger)' : 'var(--clr-text)' }}>
                    {stats.pendingVerifications}
                  </h2>
                </div>
                <div className="analytics-growth-icon">⏳</div>
              </div>
            </div>
          </>
        ) : (
          <div className="card" style={{ color: 'var(--clr-danger)' }}>Failed to load analytics data.</div>
        )}
      </main>
    </div>
  );
};

export default Analytics;
