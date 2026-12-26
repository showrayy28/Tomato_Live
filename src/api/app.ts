import express from 'express';

export function createApp() {
  const app = express();

  // Body parser middleware
  app.use(express.json());

  // Health check endpoint
  app.get('/health', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  return app;
}
