// PM2 进程守护配置（免 Docker 部署）
// 用法：pm2 start deploy/ecosystem.config.cjs
const path = require('path');

const rootDir = path.resolve(__dirname, '..');

module.exports = {
  apps: [
    {
      name: 'inkreader-web',
      script: path.join(rootDir, 'apps/server/dist/main.js'),
      cwd: rootDir,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
