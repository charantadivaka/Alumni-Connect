const mongoose = require('mongoose');
const bcrypt = require('bcrypt');

const portfolioProjectSchema = new mongoose.Schema({
    title: { type: String },
    description: { type: String },
    link: { type: String },
    techStack: [String],
}, { _id: false });

const badgeSchema = new mongoose.Schema({
    type: { type: String, enum: ['top_mentor', 'active_contributor', 'job_helper', 'story_author', 'event_organizer'] },
    label: String,
    icon: String,
    awardedAt: { type: Date, default: Date.now },
}, { _id: false });

const userSchema = new mongoose.Schema({
    // ── Core ──────────────────────────────────────────────
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, minlength: 6, select: false },
    role: { type: String, enum: ['student', 'alumni', 'admin', 'college_admin'], required: true },
    isTwoFactorEnabled: { type: Boolean, default: false },
    college: { type: require('mongoose').Schema.Types.ObjectId, ref: 'College', default: null },
    collegeRollNumber: { type: String, required: function () { return this.role !== 'admin' && this.role !== 'college_admin'; }, trim: true },
    // Login identifier for college_admin sub-admin accounts (matches College.collegeCode)
    collegeLoginId: { type: String, uppercase: true, trim: true },
    mustChangePassword: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
    verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedAt: { type: Date, default: null },
    profilePicture: { type: String, default: '' },
    bio: { type: String, default: '', maxlength: 600 },
    department: { type: String, default: '' },
    skills: { type: [String], default: [] },
    careerInterests: { type: [String], default: [] },
    isSuspended: { type: Boolean, default: false },

    // ── Alumni-specific ───────────────────────────────────
    graduationYear: { type: Number },
    company: { type: String, default: '' },
    designation: { type: String, default: '' },
    industry: { type: String, default: '' },
    linkedin: { type: String, default: '' },
    yearsOfExperience: { type: Number, default: 0 },
    mentorshipsCount: { type: Number, default: 0 },
    studentsHelped: { type: Number, default: 0 },
    rating: { type: Number, default: 0.0 },
    mentorshipAvailability: { type: String, enum: ['Available', 'Limited', 'Fully Booked'], default: 'Available' },
    verificationStatus: { type: String, enum: ['Pending', 'Verified', 'Rejected'], default: 'Pending' },
    idProof: { type: String, default: '' },

    // ── Student-specific ──────────────────────────────────
    currentYear: { type: Number },
    gpa: { type: Number },
    portfolio: {
        github: { type: String, default: '' },
        portfolioUrl: { type: String, default: '' },
        projects: [portfolioProjectSchema],
    },

    // ── Shared extras ────────────────────────────────────
    location: {
        city: { type: String, default: '' },
        country: { type: String, default: '' },
        lat: { type: Number, default: null },
        lng: { type: Number, default: null },
    },
    badges: [badgeSchema],
    passwordChangedAt: { type: Date, default: null },
    blockedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    reports: [{
        reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        reason: { type: String, required: true },
        status: { type: String, enum: ['Pending', 'Under Review', 'Resolved', 'Dismissed'], default: 'Pending' },
        createdAt: { type: Date, default: Date.now }
    }],
}, { timestamps: true });

const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

// Hash password before save (skip if already bcrypt-hashed during OTP pre-registration)
userSchema.pre('save', async function () {
    if (!this.isModified('password') || BCRYPT_HASH_RE.test(this.password)) return;
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
});

userSchema.methods.comparePassword = async function (candidate) {
    return bcrypt.compare(candidate, this.password);
};

// Strip password hash on JSON/Object serialization (covers User.create() & toObject() responses)
const stripSensitiveFields = (_doc, ret) => {
    delete ret.password;
    return ret;
};
userSchema.set('toJSON', { transform: stripSensitiveFields });
userSchema.set('toObject', { transform: stripSensitiveFields });

// Indexes for performance
userSchema.index(
    { college: 1, collegeRollNumber: 1 },
    {
        unique: true,
        partialFilterExpression: {
            collegeRollNumber: { $type: 'string', $gt: '' },
        },
    }
);
userSchema.index(
    { collegeLoginId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            collegeLoginId: { $type: 'string', $gt: '' },
        },
    }
);
userSchema.index({ college: 1 });
userSchema.index({ role: 1, college: 1 });
userSchema.index({ role: 1, verificationStatus: 1, isSuspended: 1, college: 1 });
userSchema.index({ industry: 1 });
userSchema.index({ createdAt: -1 });
userSchema.index(
    { createdAt: -1, _id: 1 },
    { partialFilterExpression: { 'reports.0': { $exists: true } } }
);

// ── Elasticsearch Sync Hooks ─────────────────────────────────────────
userSchema.post('save', async function (doc) {
    const { syncToElasticsearch, buildUserSearchDoc } = require('../shared/services/searchSync');
    // Only index alumni/students, ignore admins and college sub-admins for search
    if (doc.role === 'admin' || doc.role === 'college_admin') return;

    await syncToElasticsearch('users', doc._id, buildUserSearchDoc(doc));
});

userSchema.post('findOneAndUpdate', async function (doc) {
    if (!doc || doc.role === 'admin' || doc.role === 'college_admin') return;
    const { syncToElasticsearch, buildUserSearchDoc } = require('../shared/services/searchSync');
    await syncToElasticsearch('users', doc._id, buildUserSearchDoc(doc));
});

userSchema.post('findOneAndDelete', async function (doc) {
    if (!doc) return;
    const { removeFromElasticsearch } = require('../shared/services/searchSync');
    await removeFromElasticsearch('users', doc._id);
});
userSchema.post('deleteOne', { document: true, query: false }, async function (doc) {
    const { removeFromElasticsearch } = require('../shared/services/searchSync');
    await removeFromElasticsearch('users', doc._id);
});

module.exports = mongoose.model('User', userSchema);
