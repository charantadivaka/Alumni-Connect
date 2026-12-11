import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import ChatWorkspace from '../src/components/messages/ChatWorkspace';
import StudentJobsHub from '../src/pages/Student/JobsHub';
import SavedItems from '../src/pages/Student/SavedItems';

const mocks = vi.hoisted(() => ({
  user: { _id: 'student-1', role: 'student', name: 'Riya Sharma' },
  socket: null,
  messageService: {
    getThreads: vi.fn(),
    getConversation: vi.fn(),
    markRead: vi.fn(),
    send: vi.fn(),
    delete: vi.fn(),
    block: vi.fn(),
    report: vi.fn(),
    deleteConversation: vi.fn(),
  },
  connectionService: {
    getMy: vi.fn(),
  },
  bookmarkService: {
    getAll: vi.fn(),
    toggle: vi.fn(),
  },
  notificationService: {
    getAll: vi.fn(),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
  },
  jobService: {
    getAll: vi.fn(),
  },
  applicationService: {
    getMy: vi.fn(),
  },
}));

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user, logout: vi.fn() }),
}));

vi.mock('../src/context/SocketContext', () => ({
  useSocket: () => ({
    socket: mocks.socket,
    onlineUsers: ['alumni-1'],
    isOnline: (id) => id === 'alumni-1',
  }),
}));

vi.mock('../src/services/messageService', () => ({
  messageService: mocks.messageService,
  notificationService: mocks.notificationService,
}));

vi.mock('../src/services/otherServices', () => ({
  connectionService: mocks.connectionService,
  bookmarkService: mocks.bookmarkService,
}));

vi.mock('../src/services/jobService', () => ({
  jobService: mocks.jobService,
  applicationService: mocks.applicationService,
}));

function makeMockSocket() {
  const listeners = new Map();
  return {
    on: vi.fn((ev, fn) => {
      const list = listeners.get(ev) || [];
      list.push(fn);
      listeners.set(ev, list);
    }),
    off: vi.fn((ev, fn) => {
      const list = listeners.get(ev) || [];
      listeners.set(ev, list.filter((f) => f !== fn));
    }),
    emit: vi.fn(),
    trigger(ev, payload) {
      for (const fn of listeners.get(ev) || []) {
        fn(payload);
      }
    },
  };
}

describe('ChatWorkspace stability & payloads (MED-12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.socket = makeMockSocket();
    mocks.notificationService.getAll.mockResolvedValue([]);
    mocks.messageService.markRead.mockResolvedValue({});
    mocks.messageService.getConversation.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('calls markRead in startChatWithConnection, validates attachments, receives real _id + file, and clears typing timer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const partner = { _id: 'alumni-1', name: 'Kabir Verma', role: 'alumni' };

    mocks.messageService.getThreads.mockResolvedValue([
      { partner, unreadCount: 3, lastMessage: { text: 'Unread hi', createdAt: new Date().toISOString() } },
    ]);
    mocks.connectionService.getMy.mockResolvedValue([
      { status: 'Accepted', sender: { _id: 'student-1' }, receiver: partner },
    ]);

    const view = render(
      <MemoryRouter>
        <ChatWorkspace />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Kabir Verma')).toBeInTheDocument();
    });

    // Open Contacts drawer and start chat via startChatWithConnection
    fireEvent.click(screen.getByTitle('Start a new conversation'));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Search contacts...')).toBeInTheDocument();
    });

    const contactRow = screen.getAllByText('Kabir Verma')[0].closest('div[style*="cursor: pointer"]');
    await act(async () => {
      fireEvent.click(contactRow);
    });

    await waitFor(() => {
      expect(mocks.messageService.markRead).toHaveBeenCalledWith('alumni-1');
    });

    // Reject .docx and > 3.5MB files
    const fileInput = view.container.querySelector('input[type="file"]');
    expect(fileInput.getAttribute('accept')).not.toContain('.docx');

    const badDoc = new File(['doc'], 'notes.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    fireEvent.change(fileInput, { target: { files: [badDoc] } });
    expect(alertSpy).toHaveBeenCalledWith(expect.stringContaining('Unsupported file type'));

    const bigPdf = new File([new Uint8Array(Math.floor(3.6 * 1024 * 1024))], 'huge.pdf', {
      type: 'application/pdf',
    });
    fireEvent.change(fileInput, { target: { files: [bigPdf] } });
    expect(alertSpy).toHaveBeenCalledWith('File size must be under 3.5MB.');

    // Receive real-time socket message with real Mongo ObjectId + attachment
    const realMongoId = '507f1f77bcf86cd799439011';
    await act(async () => {
      mocks.socket.trigger('receive_message', {
        _id: realMongoId,
        senderId: 'alumni-1',
        text: 'See attached guide',
        fileUrl: 'https://cdn.example.com/guide.pdf',
        fileType: 'document',
        fileName: 'guide.pdf',
        createdAt: new Date().toISOString(),
      });
    });

    expect(screen.getAllByText('See attached guide')).toHaveLength(2);
    const attachmentLink = screen.getByText('guide.pdf').closest('a');
    expect(attachmentLink).toHaveAttribute('href', 'https://cdn.example.com/guide.pdf');
    expect(screen.getByTitle('Reply')).toBeInTheDocument();

    // Typing schedules stop_typing, which is cancelled if component unmounts before 1500ms
    const input = screen.getByPlaceholderText('Type a message…');
    fireEvent.change(input, { target: { value: 'Hello' } });
    mocks.socket.emit.mockClear();

    view.unmount();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(mocks.socket.emit).not.toHaveBeenCalledWith('stop_typing', expect.anything());
  });
});

describe('Hub sync & SavedItems links (MED-15)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.socket = makeMockSocket();
    mocks.notificationService.getAll.mockResolvedValue([]);
    mocks.messageService.getThreads.mockResolvedValue([]);
    mocks.bookmarkService.getAll.mockResolvedValue([]);
    mocks.jobService.getAll.mockResolvedValue({ jobs: [], totalPages: 1 });
    mocks.applicationService.getMy.mockResolvedValue([]);
  });

  it('syncs Student JobsHub with URL changes without double-mounting Sidebar', async () => {
    function NavHelper() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate('/student/jobs-hub?tab=applications')}>
          Go Apps
        </button>
      );
    }

    const { container } = render(
      <MemoryRouter initialEntries={['/student/jobs-hub/jobs']}>
        <NavHelper />
        <Routes>
          <Route path="/student/jobs-hub" element={<StudentJobsHub />} />
          <Route path="/student/jobs-hub/:section" element={<StudentJobsHub />} />
        </Routes>
      </MemoryRouter>
    );

    // Only one <aside> sidebar is rendered despite active child page wrapping <Sidebar />
    await waitFor(() => {
      expect(container.querySelectorAll('aside')).toHaveLength(1);
    });
    expect(mocks.notificationService.getAll).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('Go Apps'));

    await waitFor(() => {
      expect(mocks.applicationService.getMy).toHaveBeenCalled();
    });
    expect(container.querySelectorAll('aside')).toHaveLength(1);
  });

  it('renders User bookmarks and uses real schema fields + deep links in SavedItems', async () => {
    mocks.bookmarkService.getAll.mockResolvedValue([
      {
        _id: 'bm-job',
        refModel: 'Job',
        refId: 'job-1',
        createdAt: '2026-01-01T00:00:00Z',
        details: {
          _id: 'job-1',
          title: 'Backend Engineer',
          company: 'Acme Corp',
          location: 'Remote',
          applicationLink: 'https://acme.example.com/apply',
        },
      },
      {
        _id: 'bm-event',
        refModel: 'Event',
        refId: 'ev-1',
        createdAt: '2026-01-02T00:00:00Z',
        details: {
          _id: 'ev-1',
          title: 'Alumni Meetup',
          link: 'https://events.example.com/rsvp',
        },
      },
      {
        _id: 'bm-user',
        refModel: 'User',
        refId: 'alum-9',
        createdAt: '2026-01-03T00:00:00Z',
        details: {
          _id: 'alum-9',
          name: 'Meera Nair',
          role: 'alumni',
          designation: 'Staff Engineer',
          company: 'FinTech',
        },
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/student/saved']}>
        <Routes>
          <Route path="/student/saved" element={<SavedItems />} />
          <Route path="/student/alumni/:id" element={<div data-testid="alumni-profile">Alumni Profile Dest</div>} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Backend Engineer')).toBeInTheDocument();
    });

    expect(screen.getByText('Apply').closest('a')).toHaveAttribute('href', 'https://acme.example.com/apply');
    expect(screen.getByText('Register').closest('a')).toHaveAttribute('href', 'https://events.example.com/rsvp');
    expect(screen.getByText('Meera Nair')).toBeInTheDocument();

    fireEvent.click(screen.getByText('People'));
    expect(screen.getByText('Meera Nair')).toBeInTheDocument();
    expect(screen.queryByText('Backend Engineer')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('View Profile'));
    expect(screen.getByTestId('alumni-profile')).toBeInTheDocument();
  });
});
