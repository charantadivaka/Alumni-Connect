import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const mockLogin = vi.fn();

vi.mock('../src/context/AuthContext', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useAuth: () => ({
      user: { _id: 'adm_1', name: 'Super Admin', role: 'admin' },
      loading: false,
      login: mockLogin,
      logout: vi.fn(),
      updateUser: vi.fn(),
      isStudent: false,
      isAlumni: false,
      isCollegeAdmin: false,
      isAdmin: true,
    }),
  };
});

vi.mock('../src/components/layout/Sidebar', () => ({
  Sidebar: () => <nav data-testid="mock-sidebar" />,
}));

vi.mock('../src/components/layout/PublicNavbar', () => ({
  PublicNavbar: () => <header data-testid="mock-navbar" />,
}));

vi.mock('../src/services/authService', () => ({
  authService: {
    collegeAdminLogin: vi.fn(),
    verify2FALogin: vi.fn(),
  },
}));

vi.mock('../src/services/adminService', () => ({
  adminService: {
    getColleges: vi.fn(),
    getSubAdmins: vi.fn(),
    toggleSubAdminSuspend: vi.fn(),
    deleteSubAdmin: vi.fn(),
    issueCollegeSubAdmin: vi.fn(),
    getActivityLogs: vi.fn(),
  },
}));

import { roleHomePath } from '../src/context/AuthContext';
import { authService } from '../src/services/authService';
import { adminService } from '../src/services/adminService';
import CollegeAdminLogin from '../src/pages/CollegeAdmin/CollegeAdminLogin';
import SubAdmins from '../src/pages/Admin/SubAdmins';
import ActivityLogs from '../src/pages/Admin/ActivityLogs';

describe('College Sub-Admin Frontend Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('roleHomePath maps every role accurately including college_admin', () => {
    expect(roleHomePath('college_admin')).toBe('/college-admin/dashboard');
    expect(roleHomePath('admin')).toBe('/admin/dashboard');
    expect(roleHomePath('alumni')).toBe('/alumni/dashboard');
    expect(roleHomePath('student')).toBe('/student/dashboard');
    expect(roleHomePath('unknown')).toBe('/');
  });

  it('CollegeAdminLogin auto-uppercases College ID, logs in, and navigates to dashboard', async () => {
    const user = userEvent.setup();
    const mockSubAdmin = { _id: 'sa_1', name: 'MIT Admin', role: 'college_admin', collegeLoginId: 'CLG-MIT234' };
    authService.collegeAdminLogin.mockResolvedValueOnce({ user: mockSubAdmin });

    render(
      <MemoryRouter initialEntries={['/college-admin/login']}>
        <Routes>
          <Route path="/college-admin/login" element={<CollegeAdminLogin />} />
          <Route path="/college-admin/dashboard" element={<div>College Admin Dashboard View</div>} />
        </Routes>
      </MemoryRouter>
    );

    await user.type(screen.getByLabelText(/College ID/i), 'clg-mit234');
    await user.type(screen.getByLabelText(/^Password$/i), 'Secret123!');
    await user.click(screen.getByRole('button', { name: /Sign In as College Admin/i }));

    await waitFor(() => {
      expect(authService.collegeAdminLogin).toHaveBeenCalledWith({
        collegeId: 'CLG-MIT234',
        password: 'Secret123!',
      });
    });
    expect(mockLogin).toHaveBeenCalledWith(mockSubAdmin);
    expect(await screen.findByText('College Admin Dashboard View')).toBeInTheDocument();
  });

  it('CollegeAdminLogin surfaces API error on invalid credentials', async () => {
    const user = userEvent.setup();
    authService.collegeAdminLogin.mockRejectedValueOnce(new Error('Invalid College ID or password'));

    render(
      <MemoryRouter>
        <CollegeAdminLogin />
      </MemoryRouter>
    );

    await user.type(screen.getByLabelText(/College ID/i), 'CLG-BAD999');
    await user.type(screen.getByLabelText(/^Password$/i), 'wrong');
    await user.click(screen.getByRole('button', { name: /Sign In as College Admin/i }));

    expect(await screen.findByText('Invalid College ID or password')).toBeInTheDocument();
  });

  it('SubAdmins displays College ID and confirms deletion while warning logs are preserved', async () => {
    const user = userEvent.setup();
    adminService.getColleges.mockResolvedValueOnce([
      { _id: 'col_1', name: 'MIT Test', collegeCode: 'CLG-MIT234' },
    ]);
    adminService.getSubAdmins.mockResolvedValue({
      subAdmins: [
        {
          _id: 'sa_1',
          name: 'MIT Admin',
          email: 'ops@mit.edu',
          collegeLoginId: 'CLG-MIT234',
          isSuspended: false,
          lastLoginAt: null,
          college: { _id: 'col_1', name: 'MIT Test', collegeCode: 'CLG-MIT234' },
          stats: { verificationsCount: 6, rejectionsCount: 1, totalActions: 12 },
        },
      ],
      page: 1,
      total: 1,
      totalPages: 1,
    });
    adminService.deleteSubAdmin.mockResolvedValueOnce({ email: 'ops@mit.edu' });

    render(
      <MemoryRouter>
        <SubAdmins />
      </MemoryRouter>
    );

    expect(await screen.findByText('CLG-MIT234')).toBeInTheDocument();
    expect(screen.getByText(/12 total logged actions/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Delete$/i }));
    expect(screen.getByText(/historical audit logs will be preserved/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Delete Sub-Admin/i }));
    await waitFor(() => {
      expect(adminService.deleteSubAdmin).toHaveBeenCalledWith('sa_1');
    });
    expect(await screen.findByText(/Deleted sub-admin ops@mit\.edu/i)).toBeInTheDocument();
  });

  it('ActivityLogs renders deleted sub-admin snapshot fields cleanly', async () => {
    adminService.getColleges.mockResolvedValueOnce([]);
    adminService.getActivityLogs.mockResolvedValueOnce({
      logs: [
        {
          _id: 'log_1',
          actorRole: 'college_admin',
          actorName: 'Former MIT Sub-Admin',
          actorEmail: 'former@mit.edu',
          actorCollegeCode: 'CLG-MIT234',
          collegeId: { _id: 'col_1', name: 'MIT Test', collegeCode: 'CLG-MIT234' },
          action: 'VERIFY_STUDENT',
          details: 'student s@mit.edu marked as Verified',
          ip: '127.0.0.1',
          createdAt: new Date().toISOString(),
        },
      ],
      page: 1,
      total: 1,
      totalPages: 1,
    });

    render(
      <MemoryRouter>
        <ActivityLogs />
      </MemoryRouter>
    );

    const table = await screen.findByRole('table');
    expect(await within(table).findByText('Former MIT Sub-Admin')).toBeInTheDocument();
    expect(within(table).getByText(/former@mit\.edu/i)).toBeInTheDocument();
    expect(within(table).getByText('VERIFY STUDENT')).toBeInTheDocument();
    expect(within(table).getByText('CLG-MIT234')).toBeInTheDocument();
  });
});
