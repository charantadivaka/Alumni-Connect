# 🎓 AlumniConnect — Professional Campus Alumni & Mentorship Network

A full-stack MERN application connecting university students with alumni for mentorship, mock interviews, and job referrals.

## 🚀 Quick Start

### Prerequisites
- Node.js 18+
- MongoDB (local or Atlas)

### Backend
```bash
# Install dependencies
npm install

# Copy env file and fill in your values
cp .env.example .env

# Start backend (dev)
npm run dev
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

Backend runs on **http://localhost:5000**  
Frontend runs on **http://localhost:5173** (Vite proxies `/api` → backend)

---

## 🌟 Features

| Feature | Description |
|---|---|
| Dual-Role Auth | Student & alumni onboarding with JWT httpOnly cookies |
| Smart Matching | Score-based alumni discovery (skills + industry + interests) |
| Job Board | Alumni post jobs; students apply with pipeline tracking |
| Mentorship | Slot-based session booking with feedback |
| Mock Interviews | Technical/HR/Case Study practice with alumni |
| Referral System | Request and track referrals from alumni |
| Real-time Chat | Socket.io messaging with online presence |
| Notifications | Real-time in-app alerts for all events |
| Events | RSVP-based campus events and webinars |
| Forum | Community discussion boards with upvotes |
| Success Stories | Alumni career journeys with likes |
| Resume Manager | Upload base64 resumes, attach to applications |
| Admin Dashboard | User verification queue, sub-admin management, audit logs + analytics |
| College Admin Portal | College ID login for college-scoped student/alumni verification & suspension |


---

## 🗂 Project Structure

```
AlumniConnect-holidays/
├── backend/
│   ├── server.js           ← Express + Socket.io API entry
│   ├── worker.js           ← BullMQ background worker entry
│   ├── config/             ← DB, Redis, Elasticsearch, Cloudinary, Prometheus, Logger, Swagger
│   ├── modules/            ← Modular routes, controllers & services (auth, admin, colleges, community, connections, events, interviews, jobs, match, mentorship, messages, notifications, payments, profile, referrals, resumes, bookmarks)
│   ├── models/             ← Mongoose schemas & hooks
│   ├── middleware/         ← Auth, RBAC, CSRF, Validation, Rate limiting, Error handling
│   ├── shared/             ← Config, BullMQ queues/workers, Socket/WebRTC/presence/eventBus, utilities
│   ├── scripts/            ← CLI utilities (e.g. reindex-es.js)
│   ├── tests/              ← Jest unit & integration suites
│   └── utils/              ← Badges, Email service, JWT generation, Matching algorithm
├── frontend/
│   └── src/
│       ├── context/        ← AuthContext, SocketContext, VideoCallContext
│       ├── services/       ← Fetch-based API service layer + CSRF/refresh handling
│       ├── components/     ← Layout, Auth, ChatWorkspace, UI components
│       ├── pages/          ← Student / Alumni / Admin / Home / Shared pages
│       └── styles/         ← Modular CSS stylesheets
├── tests/                  ← Docker E2E & k6 load smoke tests
└── docker-compose.yml
```

---

## 🔐 Default Roles

| Role | Access |
|---|---|
| `student` | Browse alumni, apply for jobs, book mentorship/interviews |
| `alumni` | Post jobs, manage applications, mentor students |
| `college_admin` | Log in with generated College ID to verify/reject and suspend/unsuspend students & alumni from their own college |
| `admin` | Super admin: manage colleges, monitor sub-admin audit logs, suspend/delete/re-issue sub-admins, moderate platform, view analytics |

### College Sub-Admin Onboarding Flow
1. A college registers and pays via Razorpay at `/register-college`.
2. On verified payment (`/api/payments/verify` or Razorpay webhook), the backend idempotently generates a unique **College ID** (`CLG-XXXXXX`), creates a `college_admin` account, and emails the College ID + a 48-hour one-time **Set Password** link.
3. The sub-admin sets their password via `/reset-password` and signs in at `/college-admin/login` using their **College ID**.
4. Sub-admins can verify/reject and suspend/unsuspend **only** students and alumni belonging to their own college. Every action is recorded in `AuditLog` with actor snapshots.
5. Super admins can inspect all sub-admin activity at `/admin/activity-logs` and suspend, delete (while preserving historical logs), or re-issue sub-admins at `/admin/sub-admins`.

> **Existing student backfill:** Before enforcing sub-admin verification for newly registered students, run:
> ```bash
> node backend/scripts/verify-existing-students.js --dry-run
> node backend/scripts/verify-existing-students.js
> ```

Create an admin user directly in MongoDB:
```js
db.users.updateOne({ email: "admin@college.edu" }, { $set: { role: "admin" } })
```

---

## 🛠 Tech Stack

- **Backend**: Node.js, Express.js, MongoDB, Mongoose, Redis (`ioredis`), BullMQ, Elasticsearch, Socket.io, Prometheus (`prom-client`)
- **Auth**: JWT + httpOnly cookies (`SameSite` + double-submit CSRF), `bcrypt`
- **Frontend**: React 19, Vite, React Router v7, Recharts, WebRTC
- **HTTP**: Native `fetch` API (no Axios)
- **Styling**: Vanilla CSS with custom design system
- **Testing**: Jest, Supertest, Vitest, React Testing Library
- **Security**: `helmet` (CSP), `express-rate-limit`, `express-mongo-sanitize`, Zod validation







