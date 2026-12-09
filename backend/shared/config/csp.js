'use strict';

/**
 * Shared Content Security Policy (CSP) directives for Express Helmet.
 * Kept aligned with frontend/nginx.conf.
 */
const cspDirectives = {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com'],
    mediaSrc: ["'self'", 'blob:'],
    connectSrc: [
        "'self'",
        'ws:',
        'wss:',
        'https://api.razorpay.com',
        'https://checkout.razorpay.com',
        'https://api.cloudinary.com',
        'https://res.cloudinary.com',
    ],
    frameSrc: ['https://api.razorpay.com', 'https://checkout.razorpay.com'],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    frameAncestors: ["'none'"],
};

const swaggerCspHeader =
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;";

module.exports = {
    cspDirectives,
    swaggerCspHeader,
};
