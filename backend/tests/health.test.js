const request = require('supertest');
const express = require('express');
const mongoose = require('mongoose');

const app = express();
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'ok', uptime: 0, timestamp: new Date().toISOString() });
});
app.get('/api/health/ready', (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? 'ready' : 'not_ready',
    dependencies: { mongodb: dbReady ? 'connected' : 'disconnected' },
  });
});

describe('Health Check API', () => {
  it('GET /api/health returns 200 ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.statusCode).toEqual(200);
    expect(res.body).toHaveProperty('status', 'ok');
  });

  it('GET /api/health/ready returns 200 when MongoDB is connected', async () => {
    const res = await request(app).get('/api/health/ready');
    expect(res.statusCode).toEqual(200);
    expect(res.body).toHaveProperty('status', 'ready');
    expect(res.body.dependencies.mongodb).toBe('connected');
  });
});
