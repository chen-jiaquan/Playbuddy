import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { logInfo } from './logger.js';

const config = loadConfig();
const app = createApp(config, { logger: true });

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

try {
  await app.listen({ host: '0.0.0.0', port: config.port });
  logInfo('api.started', { port: config.port, ruleset_version: config.rulesVersion });
} catch (err) {
  console.error('api.start_failed', err);
  process.exit(1);
}
