'use strict';

/**
 * Mentor Slot Service
 * ───────────────────
 * Business logic for alumni availability slots, overlap checks, and deletion.
 */

const MentorSlot = require('../../models/MentorSlot');
const User = require('../../models/User');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../shared/utils/AppError');
const { resolveActorContext, assertSameUserCollege, assertNotBlocked } = require('../../shared/utils/tenantGuard');

const getTodayDateStr = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const VALID_TYPES = ['Mentorship', 'MockInterview', 'Both'];
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const createSlot = async (data, alumniId) => {
    const { date, startTime, duration, type } = data;

    if (!date || !DATE_RE.test(String(date).trim())) {
        throw new BadRequestError('Valid slot date (YYYY-MM-DD) is required.');
    }
    if (!startTime || !TIME_RE.test(String(startTime).trim())) {
        throw new BadRequestError('Valid start time (HH:MM) is required.');
    }

    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (date < todayStr) {
        throw new BadRequestError('Cannot create an availability slot in the past.');
    }

    const dur = Number(duration) || 45;
    if (!Number.isFinite(dur) || dur < 15 || dur > 180) {
        throw new BadRequestError('Slot duration must be between 15 and 180 minutes.');
    }

    const slotType = type || 'Both';
    if (!VALID_TYPES.includes(slotType)) {
        throw new BadRequestError(`Slot type must be one of: ${VALID_TYPES.join(', ')}`);
    }

    const [newH, newM] = startTime.split(':').map(Number);
    const newStart = newH * 60 + newM;
    const newEnd = newStart + dur;

    if (date === todayStr) {
        const nowMinutes = now.getHours() * 60 + now.getMinutes();
        if (newStart <= nowMinutes) {
            throw new BadRequestError('Cannot create an availability slot in the past.');
        }
    }

    const existingSlots = await MentorSlot.find({ alumni: alumniId, date }).lean();
    for (const slot of existingSlots) {
        const [exH, exM] = slot.startTime.split(':').map(Number);
        const exStart = exH * 60 + exM;
        const exEnd = exStart + slot.duration;

        if (newStart < exEnd && newEnd > exStart) {
            throw new BadRequestError(
                `Time slot conflicts with an existing slot: ${slot.startTime} (${slot.duration} min).`
            );
        }
    }

    try {
        return await MentorSlot.create({
            alumni: alumniId,
            date,
            startTime,
            duration: dur,
            type: slotType,
        });
    } catch (err) {
        if (err?.code === 11000) {
            throw new BadRequestError(`Time slot already exists for ${date} at ${startTime}.`);
        }
        throw err;
    }
};

const getMySlots = async (alumniId) => {
    return MentorSlot.find({ alumni: alumniId }).sort({ date: 1, startTime: 1 });
};

const getAlumniSlots = async (alumniId, requestingUser = null) => {
    if (requestingUser) {
        const [requester, alumni] = await Promise.all([
            resolveActorContext(requestingUser),
            User.findById(alumniId).select('role isSuspended college blockedUsers'),
        ]);
        if (!alumni || alumni.role !== 'alumni' || alumni.isSuspended) {
            throw new NotFoundError('Alumni mentor not found');
        }
        assertSameUserCollege(requester, alumni, 'Access restricted to slots from alumni in your college');
        assertNotBlocked(requester, alumni, 'Cannot view slots due to block settings');
    }

    return MentorSlot.find({
        alumni: alumniId,
        isBooked: false,
        date: { $gte: getTodayDateStr() },
    }).sort({ date: 1, startTime: 1 });
};

const deleteSlot = async (slotId, alumniId) => {
    const slot = await MentorSlot.findById(slotId);
    if (!slot) throw new NotFoundError('Slot not found');

    if (slot.alumni.toString() !== alumniId.toString()) {
        throw new ForbiddenError('Not authorized');
    }
    if (slot.isBooked) {
        throw new BadRequestError('Cannot delete a booked slot');
    }

    await slot.deleteOne();
};

module.exports = { createSlot, getMySlots, getAlumniSlots, deleteSlot };
