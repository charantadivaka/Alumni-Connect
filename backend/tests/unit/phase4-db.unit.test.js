'use strict';

const mongoose = require('mongoose');
const logger = require('../../config/logger');
const migrateConfig = require('../../migrate-mongo-config');
const studentMigration = require('../../migrations/20261226000000-verify-existing-students');
const {
    withTransaction,
    sessionOpts,
    isStandaloneTransactionError,
} = require('../../shared/utils/withTransaction');

describe('Phase 4 Migrations & Transactions Unit Suite (Tasks 20 & 21)', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('migrate-mongo config resolves database name and migration directory cleanly', () => {
        expect(migrateConfig.migrationsDir).toBe('migrations');
        expect(migrateConfig.moduleSystem).toBe('commonjs');
        expect(typeof migrateConfig.mongodb.databaseName).toBe('string');
        expect(migrateConfig.mongodb.databaseName.length).toBeGreaterThan(0);
    });

    it('verify-existing-students migration up/down updates pending students reversibly', async () => {
        const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 3 });
        const fakeDb = { collection: jest.fn(() => ({ updateMany })) };

        await studentMigration.up(fakeDb);
        expect(fakeDb.collection).toHaveBeenCalledWith('users');
        expect(updateMany).toHaveBeenCalledWith(
            { role: 'student', verificationStatus: 'Pending' },
            expect.objectContaining({
                $set: expect.objectContaining({
                    verificationStatus: 'Verified',
                    verifiedByMigration: '20261226000000-verify-existing-students',
                }),
            })
        );

        updateMany.mockClear();
        await studentMigration.down(fakeDb);
        expect(updateMany).toHaveBeenCalledWith(
            { role: 'student', verifiedByMigration: '20261226000000-verify-existing-students' },
            expect.objectContaining({
                $set: { verificationStatus: 'Pending' },
            })
        );
    });

    it('withTransaction runs inside a session, falls back on standalone errors, and propagates app errors', async () => {
        expect(sessionOpts(null)).toBeUndefined();
        expect(sessionOpts({ id: 1 })).toEqual({ session: { id: 1 } });
        expect(isStandaloneTransactionError({ code: 20 })).toBe(true);
        expect(isStandaloneTransactionError({ codeName: 'IllegalOperation' })).toBe(true);
        expect(isStandaloneTransactionError(new Error('Transaction numbers are only allowed on a replica set'))).toBe(true);
        expect(
            isStandaloneTransactionError(
                new Error('This MongoDB deployment does not support retryable writes. Please add retryWrites=false to your connection string.')
            )
        ).toBe(true);
        expect(isStandaloneTransactionError(new Error('Duplicate key'))).toBe(false);

        const prevState = mongoose.connection._readyState;
        try {
            // Disconnected -> fallback fn(null)
            mongoose.connection._readyState = 0;
            await expect(withTransaction(async (s) => s)).resolves.toBeNull();

            // Connected replica set -> runs inside session.withTransaction
            mongoose.connection._readyState = 1;
            const fakeSession = {
                withTransaction: jest.fn(async (cb) => cb()),
                endSession: jest.fn().mockResolvedValue(undefined),
            };
            const startSpy = jest.spyOn(mongoose, 'startSession').mockResolvedValue(fakeSession);

            const res = await withTransaction(async (s) => {
                expect(s).toBe(fakeSession);
                return 'committed';
            });
            expect(res).toBe('committed');
            expect(fakeSession.withTransaction).toHaveBeenCalledTimes(1);
            expect(fakeSession.endSession).toHaveBeenCalledTimes(1);

            // Standalone replica-set error -> falls back gracefully
            jest.spyOn(logger, 'warn').mockImplementation(() => {});
            fakeSession.withTransaction.mockRejectedValueOnce(
                Object.assign(new Error('replica set required'), { code: 20 })
            );
            const fallbackRes = await withTransaction(async (s) => (s === null ? 'fallback' : 'tx'));
            expect(fallbackRes).toBe('fallback');

            // Standalone error (retryable writes) -> falls back gracefully
            fakeSession.withTransaction.mockRejectedValueOnce(
                new Error('This MongoDB deployment does not support retryable writes. Please add retryWrites=false to your connection string.')
            );
            await expect(withTransaction(async (s) => (s === null ? 'fallback-rw' : 'tx'))).resolves.toBe('fallback-rw');

            // Standalone topology ('Single') -> skips starting a session altogether
            const prevClient = mongoose.connection.client;
            mongoose.connection.client = { topology: { description: { type: 'Single' } } };
            startSpy.mockClear();
            await expect(withTransaction(async (s) => (s === null ? 'skipped-session' : 'tx'))).resolves.toBe('skipped-session');
            expect(startSpy).not.toHaveBeenCalled();
            mongoose.connection.client = prevClient;

            // Real app error -> rethrows
            fakeSession.withTransaction.mockRejectedValueOnce(new Error('Business rule violation'));
            await expect(withTransaction(async () => 'never')).rejects.toThrow('Business rule violation');

            startSpy.mockRestore();
        } finally {
            mongoose.connection._readyState = prevState;
        }
    });
});
