'use strict';

const slotService = require('./slot.service');
const { sendSuccess } = require('../../shared/utils/response');

const createSlot = async (req, res, next) => {
    try {
        const slot = await slotService.createSlot(req.body, req.user._id);
        sendSuccess(res, slot, 'Slot created', 201);
    } catch (err) {
        next(err);
    }
};

const getMySlots = async (req, res, next) => {
    try {
        const slots = await slotService.getMySlots(req.user._id);
        sendSuccess(res, slots);
    } catch (err) {
        next(err);
    }
};

const getAlumniSlots = async (req, res, next) => {
    try {
        const slots = await slotService.getAlumniSlots(req.params.alumniId, req.user);
        sendSuccess(res, slots);
    } catch (err) {
        next(err);
    }
};

const deleteSlot = async (req, res, next) => {
    try {
        await slotService.deleteSlot(req.params.id, req.user._id);
        sendSuccess(res, null, 'Slot deleted');
    } catch (err) {
        next(err);
    }
};

module.exports = { createSlot, getMySlots, getAlumniSlots, deleteSlot };
