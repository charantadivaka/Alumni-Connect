/**
 * Vitest setup file for frontend tests.
 * Runs before each test file.
 * Uses jsdom environment (configured in vite.config.js test block).
 */
import '@testing-library/jest-dom';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
