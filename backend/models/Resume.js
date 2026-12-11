const mongoose = require('mongoose');

const resumeSchema = new mongoose.Schema({
    student:            { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name:               { type: String, required: true },         // e.g. "Backend Resume v2"
    fileData:           { type: String, required: true },         // Cloudinary URL or base64 fallback
    cloudinaryPublicId: { type: String, default: '' },            // Stored for deterministic asset cleanup
    fileType:           { type: String, default: 'application/pdf' },
    isDefault:          { type: Boolean, default: false },
}, { timestamps: true });

resumeSchema.index({ student: 1, createdAt: -1 });
resumeSchema.index(
    { student: 1 },
    { unique: true, partialFilterExpression: { isDefault: true } }
);

module.exports = mongoose.model('Resume', resumeSchema);
