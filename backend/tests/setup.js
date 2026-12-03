const mongoose = require('mongoose');

// Ensure required env vars are available during tests
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-jest-runs-min-32-chars';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';

let mongoServer;

beforeAll(async () => {
  let uri = process.env.MONGO_URI;

  if (process.env.USE_EXTERNAL_MONGO === 'true' && uri) {
    // CI or local external MongoDB instance
  } else {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    mongoServer = await MongoMemoryServer.create();
    uri = mongoServer.getUri();
    process.env.MONGO_URI = uri;
  }

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  await mongoose.connect(uri);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

afterEach(async () => {
  // Clear all collections after each test to ensure test isolation
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
});
