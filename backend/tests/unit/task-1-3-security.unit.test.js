'use strict';

jest.mock('../../models/Bookmark');
jest.mock('../../models/User');
jest.mock('../../models/Event');
jest.mock('../../models/Connection');
jest.mock('../../models/Message');

const mongoose = require('mongoose');
const Bookmark = require('../../models/Bookmark');
const User = require('../../models/User');
const Event = require('../../models/Event');
const Connection = require('../../models/Connection');
const Message = require('../../models/Message');
const bookmarkService = require('../../modules/bookmarks/bookmark.service');
const messageService = require('../../modules/messages/message.service');
const paymentRoutes = require('../../modules/payments/payment.routes');
const { compileSafePattern } = require('../../shared/utils/safeRegex');

describe('Task 1.3 Security Hardening Unit Suite (CRIT-04, HIGH-04, HIGH-08)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('safeRegex ReDoS prevention (HIGH-04)', () => {
        it('blocks nested parentheses quantifiers, brace quantifiers inside groups, alternations under repetition, backreferences, and lookarounds', () => {
            expect(compileSafePattern('((a+))+')).toBeNull();
            expect(compileSafePattern('(?:(a+))+')).toBeNull();
            expect(compileSafePattern('(a{1,100})+')).toBeNull();
            expect(compileSafePattern('(a|a)+')).toBeNull();
            expect(compileSafePattern('(a|aa)*')).toBeNull();
            expect(compileSafePattern('([a-z]+)*')).toBeNull();
            expect(compileSafePattern('(a)\\1+')).toBeNull();
            expect(compileSafePattern('(?=a)a')).toBeNull();
            expect(compileSafePattern('a++')).toBeNull();
        });

        it('allows safe roll-number patterns including non-capturing, named groups, and non-repeated alternations', () => {
            expect(compileSafePattern('^21CS\\d{3}$')).toBeInstanceOf(RegExp);
            expect(compileSafePattern('^(?:20|21)(CS|EC)\\d{3,4}$')).toBeInstanceOf(RegExp);
            expect(compileSafePattern('^(?<yr>\\d{2})CS\\d{3}$')).toBeInstanceOf(RegExp);
            expect(compileSafePattern('^(\\d{2}-)+[A-Z]{2}$')).toBeInstanceOf(RegExp);
        });

        it('attaches rate limiter middleware to POST /api/payments/create-order', () => {
            const createOrderLayer = paymentRoutes.stack.find((l) => l.route?.path === '/create-order');
            expect(createOrderLayer).toBeTruthy();
            expect(createOrderLayer.route.stack.length).toBeGreaterThanOrEqual(2);
        });
    });

    describe('Bookmark cross-college IDOR & field allowlist guards (CRIT-04)', () => {
        const collegeA = new mongoose.Types.ObjectId();
        const collegeB = new mongoose.Types.ObjectId();
        const studentA = { _id: new mongoose.Types.ObjectId(), role: 'student', college: collegeA };
        const validEventId = new mongoose.Types.ObjectId().toString();

        it('rejects invalid refModel or refId', async () => {
            await expect(bookmarkService.toggleBookmark(validEventId, 'PaymentOrder', studentA)).rejects.toMatchObject({ statusCode: 400 });
            await expect(bookmarkService.toggleBookmark('not-an-id', 'Event', studentA)).rejects.toMatchObject({ statusCode: 400 });
        });

        it('blocks bookmarking cross-college Event or unverified User', async () => {
            Bookmark.findOne.mockResolvedValue(null);
            Event.findById.mockReturnValue({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue({ _id: validEventId, college: collegeB, isActive: true }),
                }),
            });

            await expect(bookmarkService.toggleBookmark(validEventId, 'Event', studentA)).rejects.toMatchObject({ statusCode: 403 });

            const alumniId = new mongoose.Types.ObjectId().toString();
            User.findById.mockReturnValue({
                select: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue({
                        _id: alumniId,
                        role: 'alumni',
                        verificationStatus: 'Pending',
                        isSuspended: false,
                        college: collegeA,
                    }),
                }),
            });

            await expect(bookmarkService.toggleBookmark(alumniId, 'User', studentA)).rejects.toMatchObject({ statusCode: 403 });
        });

        it('getBookmarks applies safe projection (excludes reports and User PII) and college filter', async () => {
            const bmEventId = new mongoose.Types.ObjectId();
            Bookmark.find.mockReturnValue({
                sort: jest.fn().mockReturnValue({
                    lean: jest.fn().mockResolvedValue([{ _id: new mongoose.Types.ObjectId(), refId: bmEventId, refModel: 'Event' }]),
                }),
            });

            const selectMock = jest.fn().mockReturnValue({
                lean: jest.fn().mockResolvedValue([{ _id: bmEventId, title: 'Hackathon', college: collegeA }]),
            });
            Event.find.mockReturnValue({ select: selectMock });

            const result = await bookmarkService.getBookmarks(studentA);
            expect(Event.find).toHaveBeenCalledWith(
                expect.objectContaining({
                    isActive: true,
                    $or: expect.any(Array),
                })
            );
            expect(selectMock).toHaveBeenCalledWith('-reports');
            expect(result[0].details.title).toBe('Hackathon');
        });
    });

    describe('Message replyTo cross-conversation IDOR check (HIGH-08)', () => {
        const senderId = new mongoose.Types.ObjectId().toString();
        const receiverId = new mongoose.Types.ObjectId().toString();

        it('rejects invalid or third-party replyTo message IDs', async () => {
            User.findById
                .mockResolvedValueOnce({ _id: receiverId, blockedUsers: [] })
                .mockResolvedValueOnce({ _id: senderId, blockedUsers: [] });
            Connection.findOne.mockResolvedValue({ status: 'Accepted' });

            await expect(
                messageService.saveMessage(senderId, receiverId, { text: 'Hi', replyTo: 'invalid-id' })
            ).rejects.toMatchObject({ statusCode: 400 });

            User.findById
                .mockResolvedValueOnce({ _id: receiverId, blockedUsers: [] })
                .mockResolvedValueOnce({ _id: senderId, blockedUsers: [] });
            const thirdPartyMsgId = new mongoose.Types.ObjectId().toString();
            Message.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue(null) });

            await expect(
                messageService.saveMessage(senderId, receiverId, { text: 'Quote leak', replyTo: thirdPartyMsgId })
            ).rejects.toMatchObject({ statusCode: 400 });
            expect(Message.create).not.toHaveBeenCalled();
        });

        it('allows replyTo referencing a message within the same conversation', async () => {
            const sameConvMsgId = new mongoose.Types.ObjectId().toString();
            User.findById
                .mockResolvedValueOnce({ _id: receiverId, blockedUsers: [] })
                .mockResolvedValueOnce({ _id: senderId, blockedUsers: [] });
            Connection.findOne.mockResolvedValue({ status: 'Accepted' });
            Message.findOne.mockReturnValue({ select: jest.fn().mockResolvedValue({ _id: sameConvMsgId }) });
            Message.create.mockResolvedValue({ _id: 'new-msg-1' });
            Message.findById.mockReturnValue({
                populate: jest.fn().mockResolvedValue({ _id: 'new-msg-1', replyTo: { text: 'Original' } }),
            });

            const created = await messageService.saveMessage(senderId, receiverId, {
                text: 'Valid reply',
                replyTo: sameConvMsgId,
            });
            expect(created._id).toBe('new-msg-1');
            expect(Message.create).toHaveBeenCalledWith(expect.objectContaining({ replyTo: sameConvMsgId }));
        });
    });

    describe('Deployment hardening config (MED-10)', () => {
        const fs = require('fs');
        const path = require('path');
        const originalHops = process.env.TRUST_PROXY_HOPS;

        afterEach(() => {
            if (originalHops === undefined) delete process.env.TRUST_PROXY_HOPS;
            else process.env.TRUST_PROXY_HOPS = originalHops;
            jest.resetModules();
        });

        it('parses TRUST_PROXY_HOPS safely for single, multi-hop, and disabled proxy setups', () => {
            jest.isolateModules(() => {
                delete process.env.TRUST_PROXY_HOPS;
                expect(require('../../shared/config/app').server.trustProxyHops).toBe(1);
            });
            jest.isolateModules(() => {
                process.env.TRUST_PROXY_HOPS = '2';
                expect(require('../../shared/config/app').server.trustProxyHops).toBe(2);
            });
            jest.isolateModules(() => {
                process.env.TRUST_PROXY_HOPS = '0';
                expect(require('../../shared/config/app').server.trustProxyHops).toBe(0);
            });
        });

        it('enforces non-root USER and upload limit in frontend Dockerfile & nginx.conf', () => {
            const rootDir = path.resolve(__dirname, '../../..');
            const dockerfile = fs.readFileSync(path.join(rootDir, 'frontend', 'Dockerfile'), 'utf8');
            const nginxConf = fs.readFileSync(path.join(rootDir, 'frontend', 'nginx.conf'), 'utf8');

            expect(dockerfile).toMatch(/^USER nginx$/m);
            expect(dockerfile).toContain('EXPOSE 8080');
            expect(nginxConf).toContain('listen 8080;');
            expect(nginxConf).toContain('server_tokens off;');
            expect(nginxConf).toContain('client_max_body_size 6m;');
        });
    });
});
