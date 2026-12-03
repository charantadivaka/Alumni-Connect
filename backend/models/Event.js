const mongoose = require('mongoose');

const eventSchema = new mongoose.Schema({
    title:       { type: String, required: true, trim: true },
    description: { type: String, required: true },
    category:    { type: String, enum: ['Webinar', 'Career Fair', 'Networking', 'Workshop', 'Hackathon', 'Seminar', 'Tech Talk', 'Coding Contest', 'Other'], default: 'Other' },
    date:        { type: Date, required: true },
    location:    { type: String, default: 'Online' },
    link:        { type: String, default: '' },
    banner:      { type: String, default: '' },
    createdBy:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    college:     { type: mongoose.Schema.Types.ObjectId, ref: 'College' },
    rsvps:       [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    reports: [{
        reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        reason: { type: String, required: true },
        status: { type: String, enum: ['Pending', 'Under Review', 'Resolved', 'Dismissed'], default: 'Pending' },
        createdAt: { type: Date, default: Date.now }
    }],
    status:      { type: String, enum: ['Scheduled', 'Cancelled'], default: 'Scheduled' },
    isActive:    { type: Boolean, default: true },
}, { timestamps: true });

// Indexes for performance
eventSchema.index({ isActive: 1, date: 1 });
eventSchema.index({ college: 1, isActive: 1, date: 1 });
eventSchema.index({ date: -1 }, { partialFilterExpression: { 'reports.0': { $exists: true } } });

module.exports = mongoose.model('Event', eventSchema);
