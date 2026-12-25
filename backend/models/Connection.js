const mongoose = require('mongoose');

const connectionSchema = new mongoose.Schema({
    sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    receiver: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    pairKey: { type: String, trim: true },
    status: { type: String, enum: ['Pending', 'Accepted', 'Rejected'], default: 'Pending' },
}, { timestamps: true });

connectionSchema.pre('save', function () {
    if (this.sender && this.receiver) {
        this.pairKey = [this.sender.toString(), this.receiver.toString()].sort().join(':');
    }
});

// Prevent duplicate directional & bidirectional requests
connectionSchema.index({ sender: 1, receiver: 1 }, { unique: true });
connectionSchema.index(
    { pairKey: 1 },
    { unique: true, partialFilterExpression: { pairKey: { $type: 'string', $gt: '' } } }
);
connectionSchema.index({ receiver: 1, status: 1 });
connectionSchema.index({ sender: 1, status: 1 });

module.exports = mongoose.model('Connection', connectionSchema);
