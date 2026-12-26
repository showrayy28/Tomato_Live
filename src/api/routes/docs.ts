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
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user',
        description: 'Creates a user with a bcrypt-hashed password and returns a signed JWT token.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/RegisterRequest'
              }
            }
          }
        },
        responses: {
          '201': {
            description: 'User registered successfully',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse'
                }
              }
            }
          },
          '400': {
            description: 'Validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Email already exists',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Authenticate user and issue JWT',
        description: 'Verifies email and password and returns a JWT token valid for 2 hours.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/LoginRequest'
              }
            }
          }
        },
        responses: {
          '200': {
            description: 'Login succeeded',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/AuthResponse'
                }
              }
            }
          },
          '400': {
            description: 'Validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '401': {
            description: 'Invalid credentials',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile',
        description: 'Returns the currently authenticated user without sensitive fields.',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Authenticated user profile',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    user: { $ref: '#/components/schemas/User' }
                  },
                  required: ['user']
                }
              }
            }
          },
          '401': {
            description: 'Missing, invalid, or expired token',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '403': {
            description: 'Insufficient permissions',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'User not found',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          }
        }
      }
    },
    '/api/eval/actors': {
      post: {
        tags: ['Evaluator'],
        summary: 'Seed evaluator test actors (flag-gated)',
        description:
          'Idempotently seeds customers, restaurants, and riders in one SQL transaction and writes rider GEO/heartbeat keys to Redis. Returns 404 when ENABLE_EVAL_HOOKS is false.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/SeedActorsRequest'
              }
            }
          }
        },
        responses: {
          '201': {
            description: 'Actors seeded or returned idempotently',
            content: {
              'application/json': {
                schema: {
                  $ref: '#/components/schemas/SeedActorsResponse'
                }
              }
            }
          },
          '400': {
            description: 'Validation failed',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '404': {
            description: 'Evaluator hooks disabled',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
              }
            }
          },
          '409': {
            description: 'Email already registered with a different role',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' }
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
      UserRole: {
        type: 'string',
        enum: ['customer', 'restaurant', 'rider', 'admin']
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' },
          role: { $ref: '#/components/schemas/UserRole' },
          name: { type: 'string', example: 'Aarav Sharma' },
          created_at: { type: 'string', format: 'date-time' }
        },
        required: ['id', 'email', 'role', 'name', 'created_at']
      },
      RegisterRequest: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email', example: 'customer@example.com' },
          password: { type: 'string', minLength: 8, maxLength: 72, example: 'StrongPass123!' },
          name: { type: 'string', example: 'Aarav Sharma' },
          role: { $ref: '#/components/schemas/UserRole', default: 'customer' }
        },
        required: ['email', 'password', 'name']
      },
      LoginRequest: {
        type: 'object',
        properties: {
          email: { type: 'string', format: 'email', example: 'customer@example.com' },
          password: { type: 'string', example: 'StrongPass123!' }
        },
        required: ['email', 'password']
      },
      AuthResponse: {
        type: 'object',
        properties: {
          token: { type: 'string', description: 'Signed HS256 JWT (2h expiry)' },
          user: { $ref: '#/components/schemas/User' }
        },
        required: ['token', 'user']
      },
      SeededActor: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' }
        },
        required: ['id', 'email']
      },
      SeedActorsRequest: {
        type: 'object',
        properties: {
          near: {
            type: 'object',
            properties: {
              lat: { type: 'number', minimum: -90, maximum: 90, example: 12.9716 },
              lng: { type: 'number', minimum: -180, maximum: 180, example: 77.5946 }
            },
            required: ['lat', 'lng']
          },
          customers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1, maxLength: 72 },
                name: { type: 'string' }
              },
              required: ['email']
            }
          },
          restaurants: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1, maxLength: 72 },
                name: { type: 'string' },
                lat: { type: 'number', minimum: -90, maximum: 90 },
                lng: { type: 'number', minimum: -180, maximum: 180 }
              },
              required: ['email']
            }
          },
          riders: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                email: { type: 'string', format: 'email' },
                password: { type: 'string', minLength: 1, maxLength: 72 },
                name: { type: 'string' },
                lat: { type: 'number', minimum: -90, maximum: 90 },
                lng: { type: 'number', minimum: -180, maximum: 180 },
                capacity: { type: 'integer', minimum: 1, maximum: 10, default: 1 }
              },
              required: ['email']
            }
          }
        }
      },
      SeedActorsResponse: {
        type: 'object',
        properties: {
          customers: {
            type: 'array',
            items: { $ref: '#/components/schemas/SeededActor' }
          },
          restaurants: {
            type: 'array',
            items: { $ref: '#/components/schemas/SeededActor' }
          },
          riders: {
            type: 'array',
            items: { $ref: '#/components/schemas/SeededActor' }
          }
        },
        required: ['customers', 'restaurants', 'riders']
      },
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
