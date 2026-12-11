/**
 * frontend/tests/smoke.test.jsx
 * ─────────────────────────────────────────────────────────────────────
 * Real component smoke & interaction tests using Vitest + RTL.
 * Mocks only AuthContext, SocketContext, and API services — never the
 * UI components under test.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockLogout = vi.fn();
const mockGetThreads = vi.fn();
const mockGetNotifications = vi.fn();
const mockMarkAllRead = vi.fn();

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    user: { _id: 'test-id', name: 'Test Student', email: 'test@example.com', role: 'student' },
    logout: mockLogout,
  }),
  AuthProvider: ({ children }) => children,
}));

vi.mock('../src/context/SocketContext', () => ({
  useSocket: () => ({
    socket: null,
    onlineUsers: [],
    isOnline: () => false,
  }),
}));

vi.mock('../src/services/messageService', () => ({
  messageService: {
    getThreads: (...args) => mockGetThreads(...args),
  },
  notificationService: {
    getAll: (...args) => mockGetNotifications(...args),
    markRead: vi.fn().mockResolvedValue({}),
    markAllRead: (...args) => mockMarkAllRead(...args),
  },
}));

import { Sidebar } from '../src/components/layout/Sidebar';
import { HubShellContext } from '../src/components/layout/HubShellContext';
import NotFound from '../src/pages/Shared/NotFound.jsx';
import { Button, Input, Modal } from '../src/components/ui/index.jsx';

describe('Real UI Component Smoke Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockGetThreads.mockResolvedValue([{ _id: 't1', unreadCount: 3 }]);
    mockGetNotifications.mockResolvedValue({
      notifications: [
        { _id: 'n1', message: 'New mentorship request accepted', isRead: false, createdAt: '2026-12-01T10:00:00Z' },
      ],
    });
    mockMarkAllRead.mockResolvedValue({});
  });

  it('renders real Sidebar with student links, unread badge, and notifications drawer', async () => {
    render(
      <MemoryRouter initialEntries={['/student/dashboard']}>
        <Sidebar />
      </MemoryRouter>
    );

    expect(screen.getByText('AlumniConnect')).toBeTruthy();
    expect(screen.getByText('Test Student')).toBeTruthy();
    expect(screen.getByText('My Circle')).toBeTruthy();
    expect(screen.getByText('Saved Items')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText('3')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    await waitFor(() => {
      expect(screen.getByText('New mentorship request accepted')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /mark all read/i }));
    expect(mockMarkAllRead).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /logout/i }));
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it('suppresses Sidebar inside HubShellContext and renders real NotFound page', () => {
    const { container } = render(
      <MemoryRouter>
        <HubShellContext.Provider value={true}>
          <Sidebar />
        </HubShellContext.Provider>
      </MemoryRouter>
    );
    expect(container.innerHTML).toBe('');

    render(
      <MemoryRouter>
        <NotFound />
      </MemoryRouter>
    );
    expect(screen.getByText('404')).toBeTruthy();
    expect(screen.getByText('Page Not Found')).toBeTruthy();
    expect(screen.getByRole('link', { name: /go home/i }).getAttribute('href')).toBe('/');
  });

  it('renders real shared UI kit Input, Button, and Modal controls', () => {
    const onClose = vi.fn();
    render(
      <div>
        <Input id="email" label="Work Email" error="Invalid address" readOnly value="bad" />
        <Button type="button">Submit</Button>
        <Modal open title="Confirm Action" onClose={onClose}>
          <p>Proceed with action?</p>
        </Modal>
      </div>
    );

    expect(screen.getByLabelText('Work Email')).toBeTruthy();
    expect(screen.getByText('Invalid address')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeTruthy();
    expect(screen.getByText('Confirm Action')).toBeTruthy();
    expect(screen.getByText('Proceed with action?')).toBeTruthy();
  });
});
