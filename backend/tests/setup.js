const mongoose = require('mongoose');

// Ensure required env vars are available during tests
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-jest-runs-min-32-chars';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

let mongoServer;

beforeAll(async () => {
  let uri = process.env.MONGO_URI;

  if (process.env.USE_EXTERNAL_MONGO === 'true' && uri) {
    // Isolate each Jest worker to its own database so parallel suites never wipe each other's fixtures
    const workerId = process.env.JEST_WORKER_ID || '1';
    const workerSuffix = `_worker_${workerId}`;
    try {
      const parsed = new URL(uri);
      const baseDb = parsed.pathname.replace(/^\/+/, '') || 'alumni-test';
      if (!baseDb.endsWith(workerSuffix)) {
        parsed.pathname = `/${baseDb}${workerSuffix}`;
      }
      uri = parsed.toString();
    } catch {
      if (!uri.includes(workerSuffix)) {
        uri = uri.replace(/(\/[^/?]+)(\?.*)?$/, `$1${workerSuffix}$2`);
      }
    }
    process.env.MONGO_URI = uri;
  } else {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    mongoServer = await MongoMemoryServer.create();
    uri = mongoServer.getUri();
    process.env.MONGO_URI = uri;
  }

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongoose.connect(uri, {
    runtimeAdapters: { os: require('os') },
  });
});

afterAll(async () => {
  const workerSym = Symbol.for('alumni.emailWorker');
  const queueSym = Symbol.for('alumni.emailQueue');
  const searchWorkerSym = Symbol.for('alumni.searchSyncWorker');
  const searchQueueSym = Symbol.for('alumni.searchSyncQueue');
  const redisSym = Symbol.for('alumni.redisClient');

  const emailWorker = globalThis[workerSym];
  if (emailWorker && typeof emailWorker.close === 'function') {
    await emailWorker.close().catch(() => {});
    delete globalThis[workerSym];
  }

  const searchWorker = globalThis[searchWorkerSym];
  if (searchWorker && typeof searchWorker.close === 'function') {
    await searchWorker.close().catch(() => {});
    delete globalThis[searchWorkerSym];
  }

  const emailQueue = globalThis[queueSym];
  if (emailQueue && typeof emailQueue.close === 'function') {
    await emailQueue.close().catch(() => {});
    delete globalThis[queueSym];
  }

  const searchQueue = globalThis[searchQueueSym];
  if (searchQueue && typeof searchQueue.close === 'function') {
    await searchQueue.close().catch(() => {});
    delete globalThis[searchQueueSym];
  }

  const redisClient = globalThis[redisSym];
  if (redisClient && !redisClient.isDummy) {
    try {
      if (redisClient.status !== 'end') {
        await redisClient.quit();
      }
    } catch {
      if (typeof redisClient.disconnect === 'function') {
        redisClient.disconnect();
      }
    }
    delete globalThis[redisSym];
  }

  if (process.env.USE_EXTERNAL_MONGO === 'true' && mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase().catch(() => {});
  }
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

afterEach(async () => {
  if (mongoose.connection.readyState !== 1) return;
  // Clear all collections after each test to ensure test isolation
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
});
