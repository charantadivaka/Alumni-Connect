module.exports = {
  testTimeout: 30000,
  verbose: true,
  collectCoverageFrom: [
    'config/**/*.js',
    'middleware/**/*.js',
    'models/**/*.js',
    'modules/**/*.js',
    'shared/**/*.js',
    'utils/**/*.js',
    '!**/node_modules/**',
  ],
  coverageReporters: ['text', 'lcov', 'json-summary'],
  coverageThreshold: {
    global: {
      statements: 65,
      branches: 52,
      functions: 58,
      lines: 68,
    },
    './config/redis.js': { lines: 75 },
    './config/elasticsearch.js': { lines: 75 },
    './config/db.js': { lines: 75 },
    './middleware/errorMiddleware.js': { lines: 80 },
  },
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/unit/**/*.test.js'],
    },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/tests/*.test.js'],
      setupFilesAfterEnv: ['<rootDir>/tests/setup.js'],
    },
  ],
};
