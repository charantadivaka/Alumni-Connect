const nodemailer = require('nodemailer');

const emailQueueModule = require('../shared/jobs/email.queue');
const { email: emailConfig, server: serverConfig } = require('../shared/config');
const { breakers } = require('../shared/utils/circuitBreaker');
const logger = require('../config/logger');

const sendMailWithResilience = (transporter, mailOptions, label = 'smtp.sendMail') =>
    breakers.smtp.execute(() => transporter.sendMail(mailOptions), { label });

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const getRequestId = () => logger.getLogContext?.().requestId;

/**
 * Creates a nodemailer transporter.
 * In development (no SMTP credentials), falls back to Ethereal (catch-all test inbox).
 */
const createTransporter = async () => {
    // If real SMTP credentials are configured, use them
    if (emailConfig.isConfigured) {
        return nodemailer.createTransport({
            host:   emailConfig.host,
            port:   emailConfig.port,
            secure: emailConfig.secure,
            auth: {
                user: emailConfig.user,
                pass: emailConfig.pass,
            },
        });
    }

    // Never fall back to Ethereal or log OTPs/reset links in production
    if (serverConfig.isProduction) {
        throw new Error('SMTP email service is not configured in production. Set SMTP_USER and SMTP_PASS.');
    }

    // Development fallback — Ethereal (fake SMTP, preview link is logged)
    const testAccount = await nodemailer.createTestAccount();
    const transporter  = nodemailer.createTransport({
        host:   'smtp.ethereal.email',
        port:   587,
        secure: false,
        auth: {
            user: testAccount.user,
            pass: testAccount.pass,
        },
    });
    transporter._isEthereal = true;
    return transporter;
};

/**
 * Internal worker function: Sends an OTP verification email.
 */
const _sendOtpEmail = async (toEmail, otp, name = 'there') => {
    const transporter = await createTransporter();
    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(toEmail);
    const otpDigits = String(otp ?? '')
        .split('')
        .map(d => `<div class="otp-digit">${escapeHtml(d)}</div>`)
        .join('');

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
  <title>Verify Your Email — AlumniConnect</title>
  <style>
    body { margin:0; padding:0; background:#0f172a; font-family:'Segoe UI',Arial,sans-serif; }
    .wrapper { max-width:520px; margin:40px auto; background:#1e293b; border-radius:16px; overflow:hidden; box-shadow:0 20px 60px rgba(0,0,0,0.4); }
    .header { background:linear-gradient(135deg,#6366f1 0%,#8b5cf6 100%); padding:36px 40px 28px; text-align:center; }
    .header h1 { margin:0; color:#fff; font-size:26px; font-weight:700; letter-spacing:-0.5px; }
    .header p  { margin:6px 0 0; color:rgba(255,255,255,0.8); font-size:14px; }
    .body { padding:36px 40px; }
    .greeting { color:#e2e8f0; font-size:16px; margin-bottom:20px; }
    .otp-label { color:#94a3b8; font-size:13px; text-transform:uppercase; letter-spacing:1px; margin-bottom:12px; }
    .otp-box { display:flex; justify-content:center; gap:10px; margin:0 0 28px; }
    .otp-digit { width:48px; height:56px; background:#0f172a; border:2px solid #6366f1; border-radius:12px;
                 display:flex; align-items:center; justify-content:center;
                 color:#a5b4fc; font-size:28px; font-weight:700; font-family:monospace; }
    .info { background:#0f172a; border-radius:10px; padding:14px 18px; margin-bottom:24px; }
    .info p { margin:0; color:#94a3b8; font-size:13px; line-height:1.6; }
    .info strong { color:#c7d2fe; }
    .divider { border:none; border-top:1px solid #334155; margin:24px 0; }
    .footer { color:#64748b; font-size:12px; text-align:center; line-height:1.6; padding-bottom:4px; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="header">
      <h1>🎓 AlumniConnect</h1>
      <p>Email Verification</p>
    </div>
    <div class="body">
      <p class="greeting">Hi <strong style="color:#a5b4fc">${safeName}</strong>,</p>
      <p style="color:#94a3b8;font-size:14px;margin-bottom:24px;">
        Thanks for signing up! Use the verification code below to confirm your email address.
        This code expires in <strong style="color:#e2e8f0">10 minutes</strong>.
      </p>
      <p class="otp-label">Your verification code</p>
      <div class="otp-box">
        ${otpDigits}
      </div>
      <div class="info">
        <p>⏱ <strong>Expires in 10 minutes</strong></p>
        <p>🔒 Never share this code with anyone.</p>
        <p>❌ If you didn't create an account, you can safely ignore this email.</p>
      </div>
      <hr class="divider"/>
      <p class="footer">
        © ${new Date().getFullYear()} AlumniConnect · Sent to ${safeEmail}<br/>
        This is an automated message — please do not reply.
      </p>
    </div>
  </div>
</body>
</html>`;

    const info = await sendMailWithResilience(transporter, {
        from:    emailConfig.from,
        to:      toEmail,
        subject: 'Your AlumniConnect Verification Code',
        html,
    }, 'smtp.sendOtpEmail');

    if (transporter._isEthereal && !serverConfig.isProduction) {
        // In development, log the preview URL so the developer can view the email (without logging raw OTP)
        logger.info('[Dev] OTP email preview', {
            previewUrl: nodemailer.getTestMessageUrl(info),
            toEmail,
        });
    }

    return info;
};



/**
 * Internal worker function: Sends a password reset email.
 */
const _sendPasswordResetEmail = async (toEmail, resetLink, name = 'there') => {
    const transporter = await createTransporter();
    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(toEmail);
    const safeLink = escapeHtml(resetLink);

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
  <title>Reset Your Password — AlumniConnect</title>
  <style>
    body { margin:0; padding:0; background:#0f172a; font-family:'Segoe UI',Arial,sans-serif; }
    .wrapper { max-width:520px; margin:40px auto; background:#1e293b; border-radius:16px; overflow:hidden; box-shadow:0 20px 60px rgba(0,0,0,0.4); }
    .header { background:linear-gradient(135deg,#6366f1 0%,#8b5cf6 100%); padding:36px 40px 28px; text-align:center; }
    .header h1 { margin:0; color:#fff; font-size:26px; font-weight:700; letter-spacing:-0.5px; }
    .header p  { margin:6px 0 0; color:rgba(255,255,255,0.8); font-size:14px; }
    .body { padding:36px 40px; }
    .greeting { color:#e2e8f0; font-size:16px; margin-bottom:20px; }
    .btn { display:block; width:fit-content; margin:24px auto; padding:14px 36px;
           background:linear-gradient(135deg,#6366f1,#8b5cf6); color:#fff; font-size:16px;
           font-weight:600; border-radius:10px; text-decoration:none; text-align:center; }
    .info { background:#0f172a; border-radius:10px; padding:14px 18px; margin-bottom:24px; }
    .info p { margin:0 0 6px; color:#94a3b8; font-size:13px; line-height:1.6; }
    .divider { border:none; border-top:1px solid #334155; margin:24px 0; }
    .footer { color:#64748b; font-size:12px; text-align:center; line-height:1.6; padding-bottom:4px; }
    .link-text { color:#a5b4fc; word-break:break-all; font-size:12px; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="header">
      <h1>🎓 AlumniConnect</h1>
      <p>Password Reset Request</p>
    </div>
    <div class="body">
      <p class="greeting">Hi <strong style="color:#a5b4fc">${safeName}</strong>,</p>
      <p style="color:#94a3b8;font-size:14px;margin-bottom:24px;">
        We received a request to reset your password. Click the button below to set a new one.
        This link expires in <strong style="color:#e2e8f0">15 minutes</strong>.
      </p>
      <a href="${safeLink}" class="btn">Reset My Password</a>
      <div class="info">
        <p>⏱ <strong style="color:#c7d2fe">Expires in 15 minutes</strong></p>
        <p>🔒 If you didn't request this, you can safely ignore this email.</p>
        <p>🔗 Or copy this link: <span class="link-text">${safeLink}</span></p>
      </div>
      <hr class="divider"/>
      <p class="footer">
        © ${new Date().getFullYear()} AlumniConnect · Sent to ${safeEmail}<br/>
        This is an automated message — please do not reply.
      </p>
    </div>
  </div>
</body>
</html>`;

    const info = await sendMailWithResilience(transporter, {
        from:    emailConfig.from,
        to:      toEmail,
        subject: 'Reset Your AlumniConnect Password',
        html,
    }, 'smtp.sendPasswordResetEmail');

    if (transporter._isEthereal && !serverConfig.isProduction) {
        logger.info('[Dev] Reset email preview', {
            previewUrl: nodemailer.getTestMessageUrl(info),
            toEmail,
        });
    }

    return info;
};



/**
 * Internal worker function: Sends a welcome email to a newly provisioned college sub-admin
 * with their unique College ID and one-time Set Password link.
 */
const _sendCollegeAdminWelcomeEmail = async (toEmail, collegeName, collegeCode, setupLink, loginUrl = '') => {
    const transporter = await createTransporter();
    const safeCollegeName = escapeHtml(collegeName);
    const safeCollegeCode = escapeHtml(collegeCode);
    const safeEmail = escapeHtml(toEmail);
    const safeSetupLink = escapeHtml(setupLink);
    const safeLoginUrl = loginUrl ? escapeHtml(loginUrl) : '';

    const loginRow = safeLoginUrl
        ? `<p>🔑 College Admin Portal: <a href="${safeLoginUrl}" style="color:#a5b4fc;word-break:break-all;">${safeLoginUrl}</a></p>`
        : '';

    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1.0"/>
  <title>Welcome to AlumniConnect — Your College ID</title>
  <style>
    body { margin:0; padding:0; background:#0f172a; font-family:'Segoe UI',Arial,sans-serif; }
    .wrapper { max-width:540px; margin:40px auto; background:#1e293b; border-radius:16px; overflow:hidden; box-shadow:0 20px 60px rgba(0,0,0,0.4); }
    .header { background:linear-gradient(135deg,#6366f1 0%,#8b5cf6 100%); padding:36px 40px 28px; text-align:center; }
    .header h1 { margin:0; color:#fff; font-size:26px; font-weight:700; letter-spacing:-0.5px; }
    .header p  { margin:6px 0 0; color:rgba(255,255,255,0.85); font-size:14px; }
    .body { padding:36px 40px; }
    .greeting { color:#e2e8f0; font-size:16px; margin-bottom:18px; }
    .id-card { background:#0f172a; border:2px solid #6366f1; border-radius:12px; padding:18px; text-align:center; margin:20px 0 24px; }
    .id-label { color:#94a3b8; font-size:12px; text-transform:uppercase; letter-spacing:1.2px; margin:0 0 8px; }
    .id-value { color:#a5b4fc; font-size:28px; font-weight:700; font-family:monospace; letter-spacing:2px; margin:0; }
    .btn { display:block; width:fit-content; margin:24px auto; padding:14px 36px;
           background:linear-gradient(135deg,#6366f1,#8b5cf6); color:#fff; font-size:16px;
           font-weight:600; border-radius:10px; text-decoration:none; text-align:center; }
    .info { background:#0f172a; border-radius:10px; padding:14px 18px; margin-bottom:24px; }
    .info p { margin:0 0 6px; color:#94a3b8; font-size:13px; line-height:1.6; }
    .divider { border:none; border-top:1px solid #334155; margin:24px 0; }
    .footer { color:#64748b; font-size:12px; text-align:center; line-height:1.6; padding-bottom:4px; }
    .link-text { color:#a5b4fc; word-break:break-all; font-size:12px; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="header">
      <h1>🎓 AlumniConnect</h1>
      <p>College Sub-Admin Access Provisioned</p>
    </div>
    <div class="body">
      <p class="greeting">Welcome, <strong style="color:#a5b4fc">${safeCollegeName}</strong>!</p>
      <p style="color:#94a3b8;font-size:14px;margin-bottom:20px;">
        Your institution's registration payment is confirmed. Use the unique <strong style="color:#e2e8f0">College ID</strong>
        below to sign in and verify students and alumni from your college.
      </p>
      <div class="id-card">
        <p class="id-label">Your College ID</p>
        <p class="id-value">${safeCollegeCode}</p>
      </div>
      <a href="${safeSetupLink}" class="btn">Set Your Password</a>
      <div class="info">
        <p>⏱ <strong style="color:#c7d2fe">This password setup link expires in 48 hours.</strong></p>
        ${loginRow}
        <p>🔒 Keep your College ID and password secure — all verification and moderation actions are logged for platform security.</p>
        <p>🔗 Or copy this setup link: <span class="link-text">${safeSetupLink}</span></p>
      </div>
      <hr class="divider"/>
      <p class="footer">
        © ${new Date().getFullYear()} AlumniConnect · Sent to ${safeEmail}<br/>
        This is an automated message — please do not reply.
      </p>
    </div>
  </div>
</body>
</html>`;

    const info = await sendMailWithResilience(transporter, {
        from:    emailConfig.from,
        to:      toEmail,
        subject: `Your AlumniConnect College ID — ${collegeName}`,
        html,
    }, 'smtp.sendCollegeAdminWelcomeEmail');

    if (transporter._isEthereal && !serverConfig.isProduction) {
        logger.info('[Dev] College admin welcome email preview', {
            previewUrl: nodemailer.getTestMessageUrl(info),
            collegeName,
            collegeCode,
        });
    }

    return info;
};

/**
 * Internal worker function: Sends an email when a mentorship session is accepted.
 * Propagates SMTP failures so BullMQ retries failed jobs.
 */
const _sendMentorshipAcceptedEmail = async (studentEmail, studentName, alumniName, topic) => {
    if (!emailConfig.isConfigured) return; // only fire if SMTP is configured
    const transporter = await createTransporter();
    await sendMailWithResilience(transporter, {
        from:    emailConfig.from,
        to:      studentEmail,
        subject: `Your mentorship session with ${alumniName} is confirmed!`,
        html: `<p>Hi ${escapeHtml(studentName)},</p>
               <p><strong>${escapeHtml(alumniName)}</strong> has accepted your mentorship request for <em>"${escapeHtml(topic)}"</em>.</p>
               <p>Log in to AlumniConnect to view session details and connect.</p>
               <p>Best,<br/>The AlumniConnect Team</p>`,
    }, 'smtp.sendMentorshipAcceptedEmail');
};

/**
 * Internal worker function: Sends an email to alumni when a student applies for their job.
 * Propagates SMTP failures so BullMQ retries failed jobs.
 */
const _sendJobApplicationEmail = async (alumniEmail, alumniName, studentName, jobTitle) => {
    if (!emailConfig.isConfigured) return; // only fire if SMTP is configured
    const transporter = await createTransporter();
    await sendMailWithResilience(transporter, {
        from:    emailConfig.from,
        to:      alumniEmail,
        subject: `New application for "${jobTitle}"`,
        html: `<p>Hi ${escapeHtml(alumniName)},</p>
               <p><strong>${escapeHtml(studentName)}</strong> has applied for your job posting: <em>"${escapeHtml(jobTitle)}"</em>.</p>
               <p>Log in to AlumniConnect to review their application.</p>
               <p>Best,<br/>The AlumniConnect Team</p>`,
    }, 'smtp.sendJobApplicationEmail');
};

// ── Wrapper Enqueuer Functions ──────────────────────────────────────────────

const sendOtpEmail = async (toEmail, otp, name = 'there') => {
    const queue = emailQueueModule.emailQueue;
    if (queue) {
        try {
            await queue.add(
                'sendOtpEmail',
                { type: 'OTP', payload: { toEmail, otp, name }, requestId: getRequestId() },
                { removeOnComplete: true, removeOnFail: true }
            );
            return;
        } catch (err) {
            logger.error('[Email Queue] Failed to queue OTP email; falling back to direct send', { error: err.message });
        }
    }
    await _sendOtpEmail(toEmail, otp, name);
};

const sendPasswordResetEmail = async (toEmail, resetLink, name = 'there') => {
    const queue = emailQueueModule.emailQueue;
    if (queue) {
        try {
            await queue.add(
                'sendPasswordResetEmail',
                { type: 'RESET_PASSWORD', payload: { toEmail, resetLink, name }, requestId: getRequestId() },
                { removeOnComplete: true, removeOnFail: true }
            );
            return;
        } catch (err) {
            logger.error('[Email Queue] Failed to queue reset email; falling back to direct send', { error: err.message });
        }
    }
    await _sendPasswordResetEmail(toEmail, resetLink, name);
};

const sendMentorshipAcceptedEmail = async (studentEmail, studentName, alumniName, topic) => {
    const queue = emailQueueModule.emailQueue;
    if (queue) {
        try {
            await queue.add(
                'sendMentorshipAcceptedEmail',
                {
                    type: 'MENTORSHIP_ACCEPTED',
                    payload: { studentEmail, studentName, alumniName, topic },
                    requestId: getRequestId(),
                },
                { removeOnComplete: true, removeOnFail: true }
            );
            return;
        } catch (err) {
            logger.error('[Email Queue] Failed to queue mentorship email; falling back to direct send', { error: err.message });
        }
    }
    try {
        await _sendMentorshipAcceptedEmail(studentEmail, studentName, alumniName, topic);
    } catch (err) {
        logger.error('[Email] sendMentorshipAcceptedEmail failed', { error: err.message });
    }
};

const sendJobApplicationEmail = async (alumniEmail, alumniName, studentName, jobTitle) => {
    const queue = emailQueueModule.emailQueue;
    if (queue) {
        try {
            await queue.add(
                'sendJobApplicationEmail',
                {
                    type: 'JOB_APPLICATION',
                    payload: { alumniEmail, alumniName, studentName, jobTitle },
                    requestId: getRequestId(),
                },
                { removeOnComplete: true, removeOnFail: true }
            );
            return;
        } catch (err) {
            logger.error('[Email Queue] Failed to queue job application email; falling back to direct send', { error: err.message });
        }
    }
    try {
        await _sendJobApplicationEmail(alumniEmail, alumniName, studentName, jobTitle);
    } catch (err) {
        logger.error('[Email] sendJobApplicationEmail failed', { error: err.message });
    }
};

const sendCollegeAdminWelcomeEmail = async (toEmail, collegeName, collegeCode, setupLink, loginUrl = '') => {
    const queue = emailQueueModule.emailQueue;
    if (queue) {
        try {
            await queue.add(
                'sendCollegeAdminWelcomeEmail',
                {
                    type: 'COLLEGE_ADMIN_WELCOME',
                    payload: { toEmail, collegeName, collegeCode, setupLink, loginUrl },
                    requestId: getRequestId(),
                },
                { removeOnComplete: true, removeOnFail: true }
            );
            return;
        } catch (err) {
            logger.error('[Email Queue] Failed to queue college admin welcome email; falling back to direct send', { error: err.message });
        }
    }
    await _sendCollegeAdminWelcomeEmail(toEmail, collegeName, collegeCode, setupLink, loginUrl);
};

module.exports = {
    sendOtpEmail, sendPasswordResetEmail, sendCollegeAdminWelcomeEmail,
    sendMentorshipAcceptedEmail, sendJobApplicationEmail,
    _sendOtpEmail, _sendPasswordResetEmail, _sendCollegeAdminWelcomeEmail,
    _sendMentorshipAcceptedEmail, _sendJobApplicationEmail,
    createTransporter
};
