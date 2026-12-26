'use strict';

const { test, expect } = require('@playwright/test');

const API_BASE_URL = process.env.API_BASE_URL || 'http://127.0.0.1:5000';

test.describe('AlumniConnect Critical Browser Flows', () => {
  test('landing page loads and exposes navigation to login and role selection', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Alumni/i);
    await expect(page.locator('body')).toContainText(/Alumni/i);

    const loginLink = page.locator('a[href="/login"]').first();
    await expect(loginLink).toBeVisible();
    await loginLink.click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator('input[type="email"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
  });

  test('student/alumni login rejects invalid credentials cleanly in the UI', async ({ page }) => {
    await page.goto('/login');
    await page.locator('input[type="email"]').fill('nonexistent@college.edu');
    await page.locator('input[type="password"]').fill('WrongPassword123!');
    await page.locator('button[type="submit"]').click();

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator('body')).toContainText(/invalid|incorrect|failed|error/i);
  });

  test('college admin and super admin login portals render and guard protected routes', async ({ page }) => {
    await page.goto('/college-admin/login');
    await expect(page.locator('input[type="password"]')).toBeVisible();

    await page.goto('/admin/login');
    await expect(page.locator('input[type="password"]')).toBeVisible();

    await page.goto('/student/dashboard');
    await expect(page).toHaveURL(/\/login/);

    await page.goto('/admin/activity-logs');
    await expect(page).toHaveURL(/\/login|\/admin\/login/);
  });

  test('API readiness endpoint returns ready status with X-Request-ID header', async ({ request }) => {
    const res = await request.get(`${API_BASE_URL}/api/health/ready`);
    expect(res.status()).toBe(200);
    expect(res.headers()['x-request-id']).toBeTruthy();

    const body = await res.json();
    expect(body.status).toBe('ready');
    expect(body.dependencies.mongodb).toBe('connected');
    expect(body.dependencies).toHaveProperty('elasticsearch');
    expect(body.dependencies).toHaveProperty('worker');
  });
});
