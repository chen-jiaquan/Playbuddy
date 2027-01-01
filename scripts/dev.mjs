#!/usr/bin/env node
// 无 Docker 本地调试入口（内存驱动，零外部依赖）：npm run dev:api / dev:worker
process.env.STORE_DRIVER = process.env.STORE_DRIVER || 'memory';
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret-at-least-32-bytes-long-0123456789';
process.env.COMMUNITY_ENABLED = process.env.COMMUNITY_ENABLED || 'true';
process.env.PROJECTION_ENABLED = process.env.PROJECTION_ENABLED || 'true';
process.env.ADMIN_ENABLED = process.env.ADMIN_ENABLED || 'true';
process.env.ADMIN_IP_ALLOWLIST = process.env.ADMIN_IP_ALLOWLIST || '127.0.0.1,::1';
process.env.PORT = process.env.PORT || '8080';

const target = process.argv[2] === 'worker' ? '../services/api/dist/worker.js' : '../services/api/dist/main.js';
console.log(`DEV_START: ${target} | STORE_DRIVER=${process.env.STORE_DRIVER} | PORT=${process.env.PORT}`);
await import(target);
