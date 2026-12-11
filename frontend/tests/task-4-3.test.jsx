import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import StudentDashboard from '../src/pages/Student/Dashboard';
import AlumniDashboard from '../src/pages/Alumni/Dashboard';
import MyResumes from '../src/pages/Student/MyResumes';
import AdminDashboard from '../src/pages/Admin/Dashboard';
import CollegeDetails from '../src/pages/Admin/CollegeDetails';
import Analytics from '../src/pages/Admin/Analytics';
import Login from '../src/pages/Home/Login';

const mocks = vi.hoisted(() => ({
  user: { _id: 'user-1', role: 'student', name: 'Aarav Mehta' },
  loginMock: vi.fn(),
  jobService: { getAll: vi.fn(), getMy: vi.fn() },
  applicationService: { getAlumni: vi.fn() },
  mentorshipService: { getMy: vi.fn() },
  interviewService: { getMy: vi.fn() },
  connectionService: { getMy: vi.fn() },
  resumeService: { getMy: vi.fn(), getById: vi.fn() },
  adminService: {
    getAnalytics: vi.fn(),
    getAnalyticsCharts: vi.fn(),
    getGrowth: vi.fn(),
    getCollegeDetails: vi.fn(),
    updateCollege: vi.fn(),
  },
  notificationService: { getAll: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() },
  messageService: { getThreads: vi.fn() },
  authService: { login: vi.fn(), verify2FALogin: vi.fn() },
}));

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user, login: mocks.loginMock, logout: vi.fn() }),
}));

vi.mock('../src/context/SocketContext', () => ({
  useSocket: () => ({ socket: null, onlineUsers: [], isOnline: () => false }),
}));

vi.mock('../src/services/jobService', () => ({
  jobService: mocks.jobService,
  applicationService: mocks.applicationService,
}));

vi.mock('../src/services/mentorshipService', () => ({
  mentorshipService: mocks.mentorshipService,
  interviewService: mocks.interviewService,
}));

vi.mock('../src/services/otherServices', () => ({
  connectionService: mocks.connectionService,
  resumeService: mocks.resumeService,
}));

vi.mock('../src/services/adminService', () => ({
  adminService: mocks.adminService,
}));

vi.mock('../src/services/messageService', () => ({
  notificationService: mocks.notificationService,
  messageService: mocks.messageService,
}));

vi.mock('../src/services/authService', () => ({
  authService: mocks.authService,
}));

vi.mock('recharts', () => {
  const Box = ({ children }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Box,
    LineChart: Box,
    AreaChart: Box,
    BarChart: ({ data, children }) => (
      <div data-testid="bar-chart" data-stages={JSON.stringify((data || []).map(d => d.stage))}>
        {children}
      </div>
    ),
    PieChart: Box,
    Pie: Box,
    Cell: Box,
    Line: Box,
    Area: Box,
    Bar: Box,
    XAxis: Box,
    YAxis: Box,
    CartesianGrid: Box,
    Tooltip: Box,
    Legend: Box,
  };
});

describe('Task 4.3 Dashboards, Resumes, Admin & Auth UI fixes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.notificationService.getAll.mockResolvedValue([]);
    mocks.messageService.getThreads.mockResolvedValue([]);
  });

  it('shows full unsliced stat counts in StudentDashboard and AlumniDashboard (MED-17)', async () => {
    mocks.user = { _id: 'student-1', role: 'student', name: 'Riya' };
    const sixAccepted = Array.from({ length: 6 }, (_, i) => ({
      _id: `m-${i}`,
      status: 'Accepted',
      topic: `Topic ${i}`,
    }));
    const fiveInterviews = Array.from({ length: 5 }, (_, i) => ({
      _id: `iv-${i}`,
      status: 'Accepted',
      targetRole: `SDE ${i}`,
      interviewType: 'Tech',
    }));

    mocks.jobService.getAll.mockResolvedValue({ jobs: [] });
    mocks.mentorshipService.getMy.mockResolvedValue(sixAccepted);
    mocks.interviewService.getMy.mockResolvedValue(fiveInterviews);
    mocks.connectionService.getMy.mockResolvedValue([]);

    const { unmount } = render(
      <MemoryRouter>
        <StudentDashboard />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('6')).toBeInTheDocument();
      expect(screen.getByText('5')).toBeInTheDocument();
    });
    unmount();

    mocks.user = { _id: 'alum-1', role: 'alumni', name: 'Kabir' };
    mocks.jobService.getMy.mockResolvedValue([]);
    mocks.mentorshipService.getMy.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ _id: `s-${i}`, status: 'Pending', topic: `Req ${i}` }))
    );
    mocks.applicationService.getAlumni.mockResolvedValue(
      Array.from({ length: 7 }, (_, i) => ({ _id: `a-${i}`, status: 'Applied' }))
    );

    render(
      <MemoryRouter>
        <AlumniDashboard />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('7')).toBeInTheDocument();
      expect(screen.getByText('5')).toBeInTheDocument();
    });
  });

  it('derives .docx/.doc/.pdf download extension cleanly in MyResumes (MED-17)', async () => {
    mocks.resumeService.getMy.mockResolvedValue([
      { _id: 'res-1', name: 'SDE Resume', isDefault: true, updatedAt: '2026-01-01T00:00:00Z' },
    ]);
    mocks.resumeService.getById.mockResolvedValue({
      fileType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileData: 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEs=',
    });

    let capturedDownload = '';
    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = origCreateElement(tag);
      if (tag === 'a') {
        el.click = vi.fn(() => {
          capturedDownload = el.download;
        });
      }
      return el;
    });

    render(
      <MemoryRouter>
        <MyResumes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('SDE Resume')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('⬇ Download'));
    await waitFor(() => {
      expect(capturedDownload).toBe('SDE Resume.docx');
    });
    createSpy.mockRestore();
  });

  it('renders Admin expiringColleges alert, Cancelled analytics stage, and non-mutating CollegeDetails sort (MED-18)', async () => {
    mocks.user = { _id: 'admin-1', role: 'admin', name: 'Super Admin' };
    mocks.adminService.getAnalytics.mockResolvedValue({
      pendingVerifications: 0,
      reportedPosts: 0,
      reportedUsers: 0,
      jobsApproachingDeadline: 0,
      expiringColleges: 2,
      totalUsers: 10,
    });
    mocks.adminService.getGrowth.mockResolvedValue([]);

    const dash = render(
      <MemoryRouter>
        <AdminDashboard />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/expiring or unpaid colleges/i)).toBeInTheDocument();
    });
    dash.unmount();

    mocks.adminService.getAnalyticsCharts.mockResolvedValue({
      mentorshipFunnel: [{ stage: 'Cancelled', count: 3 }],
      interviewFunnel: [],
      verificationBreakdown: [],
      jobTypes: [],
    });

    const analytics = render(
      <MemoryRouter>
        <Analytics />
      </MemoryRouter>
    );

    await waitFor(() => {
      const stages = JSON.parse(screen.getByTestId('bar-chart').getAttribute('data-stages'));
      expect(stages).toContain('Cancelled');
    });
    analytics.unmount();

    const frozenHistory = Object.freeze([
      { paymentDate: '2025-01-01', plan: 'Standard', amount: 50000, status: 'Paid' },
      { paymentDate: '2026-01-01', plan: 'Standard', amount: 50000, status: 'Paid' },
    ]);
    mocks.adminService.getCollegeDetails.mockResolvedValue({
      college: {
        _id: 'col-1',
        name: 'IIT Test',
        rollNumberPattern: '^20',
        subscriptionStatus: 'Active',
        subscriptionHistory: frozenHistory,
      },
      stats: {
        studentsCount: 1,
        alumniCount: 1,
        connectionsCount: 1,
        jobsCount: 1,
        mentorshipsCount: 1,
        activeUsersCount: 2,
      },
    });

    render(
      <MemoryRouter initialEntries={['/admin/colleges/col-1']}>
        <Routes>
          <Route path="/admin/colleges/:id" element={<CollegeDetails />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('IIT Test')).toBeInTheDocument();
    });
  });

  it('displays reset banner, deduplicates Forgot Password link, and adds Back in Login 2FA (LOW-03)', async () => {
    mocks.authService.login.mockResolvedValue({ requires2FA: true });

    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { message: 'Password updated cleanly.' } }]}>
        <Routes>
          <Route path="/login" element={<Login />} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText('Password updated cleanly.')).toBeInTheDocument();
    expect(screen.getAllByText('Forgot password?')).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'Secret@123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Back to Sign In/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Back to Sign In/i }));
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });
});
