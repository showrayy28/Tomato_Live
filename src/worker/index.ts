console.log('🔧 Tomato Live Worker started');

// Heartbeat to show worker is running
setInterval(() => {
  console.log(`💓 Worker heartbeat at ${new Date().toISOString()}`);
}, 10000); // Every 10 seconds
