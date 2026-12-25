const { z } = require('zod');
const { isPublicHttpUrl } = require('../shared/utils/fileValidation');

/**
 * Middleware that parses and validates req.body, req.query, req.params using Zod.
 * Assigns validated objects back to req so unknown/unwanted properties are stripped.
 */
const validateZod = (schema) => (req, res, next) => {
    try {
        const parsed = schema.parse({
            body: req.body,
            query: req.query,
            params: req.params,
        });
        if (parsed.body !== undefined) req.body = parsed.body;
        if (parsed.query !== undefined) req.query = parsed.query;
        if (parsed.params !== undefined) req.params = parsed.params;
        next();
    } catch (err) {
        if (err instanceof z.ZodError) {
            return res.status(400).json({
                message: err.issues[0].message,
                errors: err.issues,
            });
        }
        next(err);
    }
};

// ── Shared helpers ───────────────────────────────────────────────────────────
const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Valid ID is required');
const safeUrlOrEmpty = z.string().refine(
    (v) => v === '' || isPublicHttpUrl(v),
    { message: 'URL must be a valid public http:// or https:// address' }
);

// ── Rule Sets (Zod v4 Schemas) ───────────────────────────────────────────────

const validateLogin = validateZod(z.object({
    body: z.object({
        email: z.string().email('Valid email is required'),
        password: z.string().min(1, 'Password is required'),
    }),
}));

const validateAdminLogin = validateZod(z.object({
    body: z.object({
        username: z.string().min(1, 'Username is required'),
        password: z.string().min(1, 'Password is required'),
    }),
}));

const validateCollegeAdminLogin = validateZod(z.object({
    body: z.object({
        collegeId: z.string().trim().min(3, 'Valid College ID is required').max(50, 'College ID is too long'),
        password: z.string().min(1, 'Password is required'),
    }),
}));

const validateVerifyMember = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        status: z.enum(['Verified', 'Rejected'], { error: 'Status must be Verified or Rejected' }),
        note: z.string().trim().max(500).optional(),
    }),
}));

const validateSuspendMember = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        note: z.string().trim().max(500).optional(),
    }).optional(),
}));

const validateIssueSubAdmin = validateZod(z.object({
    params: z.object({
        collegeId: objectIdSchema,
    }),
    body: z.object({
        email: z.string().trim().email('Valid email is required'),
        name: z.string().trim().min(2, 'Name must be 2–100 characters').max(100).optional(),
    }),
}));

const validateSendOtp = validateZod(z.object({
    body: z.object({
        email: z.string().email('Valid email is required'),
        name: z.string().min(2, 'Name must be 2–100 characters').max(100, 'Name must be 2–100 characters'),
        password: z.string().min(6, 'Password must be 6–128 characters').max(128, 'Password must be 6–128 characters'),
        role: z.enum(['student', 'alumni'], { error: 'Role must be student or alumni' }),
        collegeRollNumber: z.string().max(100).optional(),
        college: objectIdSchema.optional().nullable(),
        skills: z.array(z.string().max(100)).max(50).optional(),
        careerInterests: z.array(z.string().max(100)).max(50).optional(),
        department: z.string().max(150).optional(),
        graduationYear: z.coerce.number().int().min(1950).max(2040).optional(),
        company: z.string().max(200).optional(),
        designation: z.string().max(200).optional(),
        industry: z.string().max(150).optional(),
        linkedin: safeUrlOrEmpty.optional(),
        bio: z.string().max(600).optional(),
        idProof: z.string().optional(),
        currentYear: z.coerce.number().int().min(1).max(10).optional(),
        gpa: z.coerce.number().min(0).max(10).optional(),
    }),
}));

const validateForgotPassword = validateZod(z.object({
    body: z.object({
        email: z.string().email('Valid email is required'),
    }),
}));

const validateResetPassword = validateZod(z.object({
    body: z.object({
        token: z.string().min(1, 'Reset token is required'),
        newPassword: z.string().min(6, 'New password must be 6–128 characters').max(128, 'New password must be 6–128 characters'),
    }),
}));

const validateChangePassword = validateZod(z.object({
    body: z.object({
        currentPassword: z.string().min(1, 'Current password is required'),
        newPassword: z.string().min(6, 'New password must be 6–128 characters').max(128, 'New password must be 6–128 characters'),
    }),
}));

const jobBodyFields = {
    title: z.string().min(3, 'Job title must be 3–200 characters').max(200, 'Job title must be 3–200 characters'),
    company: z.string().min(1, 'Company name is required').max(200, 'Company name is required'),
    description: z.string().min(10, 'Description must be at least 10 characters'),
    // 'Remote' is NOT a valid jobType — use the location field for remote work
    jobType: z.enum(['Full-time', 'Part-time', 'Internship', 'Contract'], {
        error: 'Invalid job type. Must be Full-time, Part-time, Internship, or Contract',
    }).optional(),
    companyWebsite: safeUrlOrEmpty.optional(),
    companyLinkedin: safeUrlOrEmpty.optional(),
    companyAddress: z.string().max(300).optional(),
    location: z.string().max(200).optional(),
    eligibilityCriteria: z.string().max(1000).optional(),
    applicableBranch: z.string().max(200).optional(),
    stipend: z.string().max(100).optional(),
    ctc: z.string().max(100).optional(),
    otherBenefits: z.string().max(1000).optional(),
    descriptionFile: z.string().optional(),
    descriptionFileName: z.string().max(255).optional(),
    aboutCompany: z.string().max(3000).optional(),
    selectionProcess: z.string().max(2000).optional(),
    skills: z.array(z.string().max(100)).max(50).optional(),
    salary: z.string().max(100).optional(),
    applicationLink: safeUrlOrEmpty.optional(),
    status: z.enum(['Active', 'Paused', 'Closed', 'Scheduled']).optional(),
    deadline: z.string().optional().nullable(),
    companyInsights: z.object({
        culture: z.string().max(2000).optional(),
        interviewTips: z.string().max(2000).optional(),
        salaryRange: z.string().max(200).optional(),
    }).optional(),
};

const validateCreateJob = validateZod(z.object({
    body: z.object(jobBodyFields),
}));

const validateUpdateJob = validateZod(z.object({
    body: z.object(jobBodyFields).partial(),
}));

const validateApplyJob = validateZod(z.object({
    body: z.object({
        jobId: objectIdSchema,
        resumeId: z.union([objectIdSchema, z.literal(''), z.null()]).optional(),
        coverNote: z.string().max(2000).optional(),
        rollNo: z.string().max(100).optional(),
        name: z.string().max(150).optional(),
        branch: z.string().max(150).optional(),
        email: z.union([z.string().email('Valid email is required'), z.literal('')]).optional(),
        mobileNo: z.string().max(30).optional(),
        cgpa: z.union([z.string().max(20), z.number().min(0).max(10)]).optional(),
        majorProjects: z.string().max(3000).optional(),
        cvFile: z.string().max(10_000_000).optional(),
        cvFileName: z.string().max(255).optional(),
    }),
}));

const validateRequestSession = validateZod(z.object({
    body: z.object({
        alumniId: objectIdSchema.refine(() => true, { message: 'Valid alumni ID is required' }),
        topic: z.string().min(3, 'Topic must be 3–300 characters').max(300, 'Topic must be 3–300 characters'),
        slotId: objectIdSchema.optional(),
        goals: z.string().max(2000).optional(),
    }),
}));

const validateCreateThread = validateZod(z.object({
    body: z.object({
        title: z.string().min(3, 'Thread title must be 3–300 characters').max(300, 'Thread title must be 3–300 characters'),
        content: z.string().min(10, 'Content must be at least 10 characters'),
        category: z.enum(['Career', 'Technical', 'Campus', 'General', 'Interview Tips', 'Campus Life', 'Opportunities', 'Other']).optional(),
    }),
}));

const validateCreateEvent = validateZod(z.object({
    body: z.object({
        title: z.string().min(3, 'Event title must be 3–200 characters').max(200, 'Event title must be 3–200 characters'),
        description: z.string().min(10, 'Description must be at least 10 characters'),
        date: z.string().datetime({ message: 'Valid event date is required (ISO8601)' }),
        category: z.enum(['Webinar', 'Career Fair', 'Networking', 'Workshop', 'Hackathon', 'Seminar', 'Tech Talk', 'Coding Contest', 'Other']).optional(),
        location: z.string().max(200).optional(),
        link: safeUrlOrEmpty.optional(),
        banner: z.string().optional(),
    }),
}));

const validateCreateStory = validateZod(z.object({
    body: z.object({
        title: z.string().min(3, 'Story title must be 3–200 characters').max(200, 'Story title must be 3–200 characters'),
        content: z.string().min(30, 'Story content must be at least 30 characters'),
        company: z.string().max(200).optional(),
        role: z.string().max(200).optional(),
        coverImage: z.string().optional(),
        tags: z.array(z.string().max(50)).max(20).optional(),
        category: z.enum(['Interview Experience', 'Career Journey', 'Placement Story', 'Internship', 'Career Advice', 'Higher Studies', 'Other']).optional(),
    }),
}));

const validateVerifyOtp = validateZod(z.object({
    body: z.object({
        email: z.string().email('Valid email is required'),
        otp: z.string()
            .length(6, 'OTP must be exactly 6 digits')
            .regex(/^\d+$/, 'OTP must be numeric'),
    }),
}));

const validateResendOtp = validateZod(z.object({
    body: z.object({
        email: z.string().email('Valid email is required'),
    }),
}));

const validateToggle2FA = validateZod(z.object({
    body: z.object({
        isEnabled: z.boolean({ error: 'isEnabled (boolean) is required' }),
    }),
}));

const validateCreateSlot = validateZod(z.object({
    body: z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid slot date (YYYY-MM-DD) is required'),
        startTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'Valid start time (HH:MM) is required'),
        duration: z.coerce.number().int().min(15).max(180).optional(),
        type: z.enum(['Mentorship', 'MockInterview', 'Both']).optional(),
    }),
}));

const validateMentorshipFeedback = validateZod(z.object({
    body: z.object({
        rating: z.coerce.number().int().min(1, 'Rating must be between 1 and 5').max(5, 'Rating must be between 1 and 5'),
        comment: z.string().max(2000).optional(),
    }),
}));

const validateInterviewFeedback = validateZod(z.object({
    body: z.object({
        rating: z.coerce.number().int().min(1, 'Rating must be between 1 and 5').max(5, 'Rating must be between 1 and 5'),
        strengths: z.string().max(2000).optional(),
        improvements: z.string().max(2000).optional(),
    }),
}));

const validateUpdateProfile = validateZod(z.object({
    body: z.object({
        name: z.string().trim().min(2, 'Name must be 2–100 characters').max(100).optional(),
        bio: z.string().max(600, 'Bio cannot exceed 600 characters').optional(),
        department: z.string().max(150).optional(),
        skills: z.array(z.string().max(100)).max(50).optional(),
        careerInterests: z.array(z.string().max(100)).max(50).optional(),
        college: objectIdSchema.optional().nullable(),
        collegeRollNumber: z.string().trim().max(100).optional(),
        graduationYear: z.coerce.number().int().min(1950).max(2040).optional(),
        company: z.string().max(200).optional(),
        designation: z.string().max(200).optional(),
        industry: z.string().max(150).optional(),
        linkedin: safeUrlOrEmpty.optional(),
        yearsOfExperience: z.coerce.number().min(0).max(80).optional(),
        mentorshipAvailability: z.enum(['Available', 'Limited', 'Fully Booked']).optional(),
        idProof: z.string().max(10_000_000).optional(),
        currentYear: z.coerce.number().int().min(1).max(10).optional(),
        gpa: z.coerce.number().min(0).max(10).optional(),
        portfolio: z.object({
            github: safeUrlOrEmpty.optional(),
            portfolioUrl: safeUrlOrEmpty.optional(),
            projects: z.array(z.object({
                title: z.string().max(150).optional(),
                description: z.string().max(1000).optional(),
                link: safeUrlOrEmpty.optional(),
                techStack: z.array(z.string().max(50)).max(20).optional(),
            })).max(20).optional(),
        }).optional(),
        location: z.union([
            z.object({
                city: z.string().max(100).optional(),
                country: z.string().max(100).optional(),
                lat: z.number().min(-90).max(90).nullable().optional(),
                lng: z.number().min(-180).max(180).nullable().optional(),
            }),
            z.string().max(200),
        ]).optional(),
    }),
}));

const validateUpdateEvent = validateZod(z.object({
    body: z.object({
        title: z.string().trim().min(3, 'Event title must be 3–200 characters').max(200).optional(),
        description: z.string().trim().min(10, 'Description must be at least 10 characters').optional(),
        date: z.string().datetime({ message: 'Valid event date is required (ISO8601)' }).optional(),
        category: z.enum(['Webinar', 'Career Fair', 'Networking', 'Workshop', 'Hackathon', 'Seminar', 'Tech Talk', 'Coding Contest', 'Other']).optional(),
        location: z.string().max(200).optional(),
        link: safeUrlOrEmpty.optional(),
        banner: z.string().max(10_000_000).optional(),
        status: z.enum(['Scheduled', 'Cancelled']).optional(),
    }),
}));

const validateEditThread = validateZod(z.object({
    body: z.object({
        title: z.string().trim().min(3).max(300).optional(),
        content: z.string().trim().min(10).optional(),
        category: z.enum(['Career', 'Technical', 'Campus', 'General', 'Interview Tips', 'Campus Life', 'Opportunities', 'Other']).optional(),
    }),
}));

const validateReply = validateZod(z.object({
    body: z.object({
        content: z.string({ error: 'Reply content is required' }).trim().min(1, 'Reply content is required').max(5000),
    }),
}));

const validateForumReport = validateZod(z.object({
    body: z.object({
        replyId: objectIdSchema.optional(),
        reason: z.string().trim().min(1, 'Report reason cannot be empty').max(1000).optional(),
    }),
}));

const validateSaveMessage = validateZod(z.object({
    body: z.object({
        receiverId: objectIdSchema,
        text: z.string().max(5000).optional(),
        replyTo: objectIdSchema.optional().nullable(),
        fileUrl: z.string().max(10_000_000).optional(),
        fileType: z.string().max(150).optional(),
        fileName: z.string().max(255).optional(),
    }),
}));

const validateEditMessage = validateZod(z.object({
    body: z.object({
        text: z.string({ error: 'Message text is required' }).trim().min(1, 'Message text cannot be empty').max(5000),
    }),
}));

const validateReportUser = validateZod(z.object({
    params: z.object({
        userId: objectIdSchema,
    }),
    body: z.object({
        reason: z.string().trim().min(1, 'Report reason cannot be empty').max(1000).optional(),
    }).optional(),
}));

const validateVerifyPayment = validateZod(z.object({
    body: z.object({
        razorpay_order_id: z.string().trim().min(1, 'razorpay_order_id is required').max(120),
        razorpay_payment_id: z.string().trim().min(1, 'razorpay_payment_id is required').max(120),
        razorpay_signature: z.string().trim().min(1, 'razorpay_signature is required').max(256),
    }),
}));

const validateUploadResume = validateZod(z.object({
    body: z.object({
        name: z.string().trim().min(1, 'Resume name is required').max(200, 'Resume name is too long'),
        fileData: z.string().max(10_000_000).optional(),
        fileUrl: safeUrlOrEmpty.optional(),
        cloudinaryPublicId: z.string().trim().max(500).optional(),
        fileType: z.string().trim().max(150).optional(),
    }),
}));

const validateCreateCollege = validateZod(z.object({
    body: z.object({
        name: z.string().trim().min(2, 'College name must be 2–200 characters').max(200),
        rollNumberPattern: z.string().trim().min(1, 'Roll number pattern is required').max(300),
        exampleFormat: z.string().trim().min(1, 'Example format is required').max(200),
        patternDescription: z.string().trim().max(500).optional(),
    }),
}));

const validateUpdateCollege = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        name: z.string().trim().min(2, 'College name must be 2–200 characters').max(200).optional(),
        rollNumberPattern: z.string().trim().min(1).max(300).optional(),
        exampleFormat: z.string().trim().min(1).max(200).optional(),
        patternDescription: z.string().trim().max(500).optional(),
        isActive: z.boolean().optional(),
        subscriptionStatus: z.enum(['Active', 'Payment Pending', 'Expired', 'Suspended']).optional(),
    }),
}));

const validateRenewSubscription = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        plan: z.string().trim().min(1).max(100).optional(),
        amount: z.coerce.number().min(0).max(100_000_000).optional(),
        expiryDate: z.string().trim().min(1).max(100).optional().nullable(),
        status: z.enum(['Paid', 'Pending', 'Failed']).optional(),
        notes: z.string().trim().max(1000).optional(),
    }),
}));

const validateBookInterview = validateZod(z.object({
    body: z.object({
        alumniId: objectIdSchema,
        slotId: z.union([objectIdSchema, z.literal(''), z.null()]).optional(),
        interviewType: z.enum(['Technical', 'HR', 'Case Study'], {
            error: 'Interview type must be Technical, HR, or Case Study',
        }),
        targetRole: z.string().trim().max(200).optional(),
    }),
}));

const validateRespondInterview = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        status: z.enum(['Accepted', 'Rejected'], { error: 'Status must be Accepted or Rejected' }),
        slotId: z.union([objectIdSchema, z.literal(''), z.null()]).optional(),
    }),
}));

const validateRequestReferral = validateZod(z.object({
    body: z.object({
        alumniId: objectIdSchema,
        jobTitle: z.string().trim().min(1, 'Job title is required').max(200),
        company: z.string().trim().min(1, 'Company name is required').max(200),
        message: z.string().max(2000).optional(),
        resumeId: z.union([objectIdSchema, z.literal(''), z.null()]).optional(),
    }),
}));

const validateRespondReferral = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        status: z.enum(['Submitted', 'Rejected', 'Not Available'], {
            error: 'Status must be Submitted, Rejected, or Not Available',
        }),
        alumniNote: z.string().max(2000).optional(),
    }),
}));

const validateUpdateJobStatus = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        status: z.enum(['Active', 'Paused', 'Closed', 'Scheduled'], {
            error: 'Invalid status. Must be Active, Paused, Closed, or Scheduled',
        }),
    }),
}));

const validateReportJob = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        reason: z.string({ error: 'Report reason is required' }).trim().min(1, 'Report reason is required').max(1000),
    }),
}));

const validateReportEvent = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        reason: z.string({ error: 'Report reason is required' }).trim().min(1, 'Report reason is required').max(1000),
    }),
}));

const validateRespondSession = validateZod(z.object({
    params: z.object({
        id: objectIdSchema,
    }),
    body: z.object({
        status: z.enum(['Accepted', 'Rejected'], { error: 'Status must be Accepted or Rejected' }),
        slotId: z.union([objectIdSchema, z.literal(''), z.null()]).optional(),
    }),
}));

module.exports = {
    validateZod,
    validateLogin,
    validateAdminLogin,
    validateCollegeAdminLogin,
    validateVerifyMember,
    validateSuspendMember,
    validateIssueSubAdmin,
    validateSendOtp,
    validateForgotPassword,
    validateResetPassword,
    validateChangePassword,
    validateCreateJob,
    validateUpdateJob,
    validateApplyJob,
    validateUpdateJobStatus,
    validateReportJob,
    validateRequestSession,
    validateRespondSession,
    validateCreateThread,
    validateCreateEvent,
    validateCreateStory,
    validateVerifyOtp,
    validateResendOtp,
    validateToggle2FA,
    validateCreateSlot,
    validateMentorshipFeedback,
    validateInterviewFeedback,
    validateBookInterview,
    validateRespondInterview,
    validateRequestReferral,
    validateRespondReferral,
    validateUpdateProfile,
    validateUpdateEvent,
    validateReportEvent,
    validateEditThread,
    validateReply,
    validateForumReport,
    validateSaveMessage,
    validateEditMessage,
    validateReportUser,
    validateVerifyPayment,
    validateUploadResume,
    validateCreateCollege,
    validateUpdateCollege,
    validateRenewSubscription,
};
