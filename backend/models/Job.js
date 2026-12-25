const mongoose = require('mongoose');

const jobSchema = new mongoose.Schema({
    title:              { type: String, required: true, trim: true }, // job designation
    company:            { type: String, required: true, trim: true }, // Company name
    companyWebsite:     { type: String, default: '' },
    companyLinkedin:    { type: String, default: '' },
    companyAddress:     { type: String, default: '' },
    location:           { type: String, default: 'Remote' }, // Work Location
    jobType:            { type: String, enum: ['Full-time', 'Part-time', 'Internship', 'Contract'], default: 'Full-time' }, // Type of Employment
    eligibilityCriteria: { type: String, default: '' },
    applicableBranch:   { type: String, default: '' },
    stipend:            { type: String, default: '' },
    ctc:                { type: String, default: '' },
    otherBenefits:      { type: String, default: '' },
    description:        { type: String, required: true }, // job description text or placeholder
    descriptionFile:    { type: String, default: '' },    // base64 file data
    descriptionFileName:{ type: String, default: '' },    // file name
    aboutCompany:       { type: String, default: '' },
    selectionProcess:   { type: String, default: '' },
    skills:             { type: [String], default: [] },
    salary:             { type: String, default: '' },
    applicationLink:    { type: String, default: '' },
    status:             { type: String, enum: ['Active', 'Paused', 'Closed', 'Scheduled'], default: 'Active' },
    deadline:           { type: Date },
    postedBy:           { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    college:            { type: mongoose.Schema.Types.ObjectId, ref: 'College', default: null },
    reports: [{
        reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        reason: { type: String, required: true },
        status: { type: String, enum: ['Pending', 'Under Review', 'Resolved', 'Dismissed'], default: 'Pending' },
        createdAt: { type: Date, default: Date.now }
    }],
    companyInsights: {
        culture:     { type: String, default: '' },
        interviewTips: { type: String, default: '' },
        salaryRange:   { type: String, default: '' },
    },
}, { timestamps: true });

// Indexes for performance
jobSchema.index({ status: 1, createdAt: -1 });
jobSchema.index({ college: 1, status: 1, createdAt: -1 });
jobSchema.index({ postedBy: 1, createdAt: -1 });
jobSchema.index({ status: 1, deadline: 1 });
jobSchema.index(
    { createdAt: -1, _id: 1 },
    { partialFilterExpression: { 'reports.0': { $exists: true } } }
);

// ── Elasticsearch Sync Hooks ─────────────────────────────────────────
jobSchema.post('save', async function (doc) {
    const { syncToElasticsearch, buildJobSearchDoc } = require('../shared/services/searchSync');
    await syncToElasticsearch('jobs', doc._id, buildJobSearchDoc(doc));
});

jobSchema.post('findOneAndUpdate', async function (doc) {
    if (!doc) return;
    const { syncToElasticsearch, buildJobSearchDoc } = require('../shared/services/searchSync');
    await syncToElasticsearch('jobs', doc._id, buildJobSearchDoc(doc));
});

jobSchema.post('findOneAndDelete', async function (doc) {
    if (!doc) return;
    const { removeFromElasticsearch } = require('../shared/services/searchSync');
    await removeFromElasticsearch('jobs', doc._id);
});
jobSchema.post('deleteOne', { document: true, query: false }, async function (doc) {
    const { removeFromElasticsearch } = require('../shared/services/searchSync');
    await removeFromElasticsearch('jobs', doc._id);
});

module.exports = mongoose.model('Job', jobSchema);
