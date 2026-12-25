const mongoose = require('mongoose');

const collegeSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true,
    },
    // Unique public-facing College ID used by college sub-admins to log in (e.g. CLG-7F3K9A)
    collegeCode: {
        type: String,
        uppercase: true,
        trim: true,
    },
    // Stored as a regex pattern string, e.g. "^S\\d{4}\\d{7}$"
    rollNumberPattern: {
        type: String,
        required: true,
        trim: true,
    },
    // Human-readable example shown to the user during registration
    exampleFormat: {
        type: String,
        required: true,
        trim: true,
    },
    // Short description / hint about the format
    patternDescription: {
        type: String,
        default: '',
        trim: true,
    },
    isActive: {
        type: Boolean,
        default: true,
    },
    // ── Fee / Payment tracking (Legacy) ──────────────────────────────────
    feesPaid: {
        type: Boolean,
        default: false,
    },
    feePaidUntil: {
        type: Date,
        default: null,
    },
    razorpayOrderId: {
        type: String,
    },
    razorpayPaymentId: {
        type: String,
    },
    
    // ── Subscription Details ─────────────────────────────────────────────
    subscriptionStatus: {
        type: String,
        enum: ['Active', 'Payment Pending', 'Expired', 'Suspended'],
        default: 'Active'
    },
    subscriptionPlan: {
        type: String,
        default: 'Standard'
    },
    subscriptionExpiry: {
        type: Date,
        default: null
    },
    subscriptionHistory: [{
        plan: String,
        amount: Number,
        status: { type: String, enum: ['Paid', 'Failed', 'Pending'] },
        paymentDate: { type: Date, default: Date.now },
        notes: String
    }],
    // Contact email of whoever registered the college
    registrantEmail: {
        type: String,
        default: '',
        trim: true,
    },
}, { timestamps: true });

collegeSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });
collegeSchema.index(
    { collegeCode: 1 },
    { unique: true, partialFilterExpression: { collegeCode: { $type: 'string', $gt: '' } } }
);
collegeSchema.index(
    { razorpayOrderId: 1 },
    { unique: true, partialFilterExpression: { razorpayOrderId: { $type: 'string' } } }
);
collegeSchema.index(
    { razorpayPaymentId: 1 },
    { unique: true, partialFilterExpression: { razorpayPaymentId: { $type: 'string' } } }
);

module.exports = mongoose.model('College', collegeSchema);
