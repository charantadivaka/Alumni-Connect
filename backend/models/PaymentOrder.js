'use strict';

const mongoose = require('mongoose');

const paymentOrderSchema = new mongoose.Schema({
    orderId: {
        type: String,
        required: true,
        unique: true,
        trim: true,
    },
    paymentId: {
        type: String,
        default: null,
        trim: true,
    },
    amount: {
        type: Number,
        required: true,
    },
    currency: {
        type: String,
        default: 'INR',
    },
    status: {
        type: String,
        enum: ['created', 'processing', 'paid', 'failed'],
        default: 'created',
    },
    collegeData: {
        collegeName: { type: String, required: true, trim: true },
        rollNumberPattern: { type: String, required: true, trim: true },
        exampleFormat: { type: String, required: true, trim: true },
        patternDescription: { type: String, default: '', trim: true },
        registrantEmail: { type: String, default: '', trim: true },
    },
    collegeId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'College',
        default: null,
    },
    subAdminProvisioned: {
        type: Boolean,
        default: false,
    },
    subAdminProvisionError: {
        type: String,
        default: '',
    },
    processedAt: {
        type: Date,
        default: null,
    },
    failureReason: {
        type: String,
        default: '',
    },
}, { timestamps: true });

paymentOrderSchema.index({ paymentId: 1 }, { sparse: true });
paymentOrderSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('PaymentOrder', paymentOrderSchema);
