const path = require('path');
const swaggerJsDoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');

const options = {
    definition: {
        openapi: '3.0.0',
        info: {
            title: 'AlumniConnect API',
            version: '1.0.0',
            description: 'Professional Campus Alumni & Mentorship Network API Documentation',
            contact: {
                name: 'API Support',
            },
        },
        servers: [
            {
                url: 'http://localhost:5000',
                description: 'Development server',
            },
            {
                url: 'https://api.alumniconnect.com',
                description: 'Production server',
            }
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                }
            }
        },
        security: [{
            bearerAuth: []
        }]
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
