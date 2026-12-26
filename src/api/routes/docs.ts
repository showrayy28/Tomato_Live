import swaggerUi from 'swagger-ui-express';

// OpenAPI 3.0 specification
export const openApiSpec = {
  openapi: '3.0.0',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Food delivery dispatch system with real-time tracking and AI support',
    contact: {
      name: 'API Support',
      url: 'https://github.com/showrayy28/Tomato_Live'
    }
  },
  servers: [
    {
      url: 'http://localhost:3000',
      description: 'Local development server'
    },
    {
      url: 'https://tomato-live-api.onrender.com',
      description: 'Production server'
    }
  ],
  tags: [
    { name: 'Health', description: 'Health check endpoints' },
    { name: 'Auth', description: 'Authentication endpoints' },
    { name: 'Orders', description: 'Order management' },
    { name: 'Riders', description: 'Rider operations' },
    { name: 'Payments', description: 'Payment webhooks' },
    { name: 'Support', description: 'AI-powered customer support' },
    { name: 'Evaluator', description: 'Contest evaluation endpoints' }
  ],
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Liveness check',
        description: 'Returns OK if the server is running',
        responses: {
          '200': {
            description: 'Server is alive',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ok' }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/ready': {
      get: {
        tags: ['Health'],
        summary: 'Readiness check',
        description: 'Verifies database and Redis connectivity',
        responses: {
          '200': {
            description: 'All dependencies are ready',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'ready' },
                    postgres: { type: 'string', example: 'connected' },
                    redis: { type: 'string', example: 'connected' }
                  }
                }
              }
            }
          },
          '503': {
            description: 'One or more dependencies unavailable',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', example: 'not_ready' },
                    postgres: { type: 'string', example: 'disconnected' },
                    redis: { type: 'string', example: 'connected' }
                  }
                }
              }
            }
          }
        }
      }
    }
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT token obtained from /api/auth/login'
      }
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Request validation failed' },
              request_id: { type: 'string', format: 'uuid' },
              details: { type: 'object' }
            },
            required: ['code', 'message']
          }
        }
      }
    }
  }
};

export const swaggerUiOptions = {
  explorer: true,
  customCss: '.swagger-ui .topbar { display: none }',
  customSiteTitle: 'Tomato Live API Documentation'
};

export { swaggerUi };
