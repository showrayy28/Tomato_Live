import { createApp } from './app.js';

const PORT = process.env.PORT || 3000;

const app = createApp();

app.listen(PORT, () => {
  console.log(`🚀 Tomato Live API server listening on port ${PORT}`);
  console.log(`📡 Health check: http://localhost:${PORT}/health`);
});
