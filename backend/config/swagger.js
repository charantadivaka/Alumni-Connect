const path = require('path');
const swaggerJsDoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');
const { server: serverConfig } = require('../shared/config');

const options = {
    definition: {
        openapi: '3.0.0',
        info: {
            title: 'AlumniConnect API',
            version: '1.0.0',
            description:
                'Professional Campus Alumni & Mentorship Network API Documentation. ' +
                'Browser sessions authenticate via HttpOnly `jwt` cookie (+ `X-CSRF-Token` header on state-changing requests). ' +
                'API clients may alternatively pass a Bearer JWT in the `Authorization` header.',
            contact: {
                name: 'API Support',
            },
        },
        servers: [
            {
                url: 'http://localhost:5000',
                description: 'Development server',
            },
            ...(serverConfig.apiPublicUrl
                ? [{ url: serverConfig.apiPublicUrl, description: 'Production server' }]
                : []),
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                },
                cookieAuth: {
                    type: 'apiKey',
                    in: 'cookie',
                    name: 'jwt',
                },
                csrfToken: {
                    type: 'apiKey',
                    in: 'header',
                    name: 'X-CSRF-Token',
                },
            }
        },
        security: [
            { bearerAuth: [] },
            { cookieAuth: [], csrfToken: [] },
        ]
    },
    apis: [
        path.join(__dirname, '../modules/*/*.routes.js').replace(/\\/g, '/'),
        path.join(__dirname, '../models/*.js').replace(/\\/g, '/'),
        path.join(__dirname, '../modules/*/*.controller.js').replace(/\\/g, '/'),
    ],
};

const specs = swaggerJsDoc(options);

module.exports = {
    swaggerUi,
    specs
};
