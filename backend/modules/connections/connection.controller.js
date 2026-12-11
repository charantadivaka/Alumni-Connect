'use strict';

const connectionService = require('./connection.service');
const User = require('../../models/User');
const { sendSuccess } = require('../../shared/utils/response');

const resolveNetworkLink = async (userId, fallback = '/network') => {
    try {
        const target = await User.findById(userId).select('role').lean();
        if (target?.role === 'alumni') return '/alumni/network';
        if (target?.role === 'student') return '/student/network';
    } catch (_) {
        // ignore lookup failures for notification routing
    }
    return fallback;
};

const sendRequest = async (req, res, next) => {
    try {
        const connection = await connectionService.sendRequest(req.user._id, req.params.id);
        
        const { sendNotification } = require('../../shared/services/notificationService');
        const link = await resolveNetworkLink(req.params.id);
        await sendNotification(req.params.id, 'connection_request',
            `${req.user.name} sent you a connection request`,
            link
        );
        
        sendSuccess(res, connection, 'Connection request sent', 201);
    } catch (err) {
        next(err);
    }
};

const getMyConnections = async (req, res, next) => {
    try {
        const connections = await connectionService.getMyConnections(req.user._id);
        sendSuccess(res, connections);
    } catch (err) {
        next(err);
    }
};

const respondToRequest = async (req, res, next) => {
    try {
        const { status } = req.body;
        const connection = await connectionService.respondToRequest(req.params.id, status, req.user._id);
        
        if (status === 'Accepted') {
            const { sendNotification } = require('../../shared/services/notificationService');
            const senderLink = await resolveNetworkLink(connection.sender);
            const link = senderLink === '/student/network' ? '/student/circle' : senderLink;
            await sendNotification(connection.sender, 'connection_accepted',
                `${req.user.name} accepted your connection request`,
                link
            );
        }
        
        sendSuccess(res, connection, `Request ${status.toLowerCase()}`);
    } catch (err) {
        next(err);
    }
};

const removeConnection = async (req, res, next) => {
    try {
        await connectionService.removeConnection(req.params.id, req.user._id);
        sendSuccess(res, null, 'Connection removed');
    } catch (err) {
        next(err);
    }
};

const getStudentsDirectory = async (req, res, next) => {
    try {
        const result = await connectionService.getStudentsDirectory(req.user, req.query);
        sendSuccess(res, result);
    } catch (err) {
        next(err);
    }
};

module.exports = {
    sendRequest, getMyConnections, respondToRequest,
    removeConnection, getStudentsDirectory
};
