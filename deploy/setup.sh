#!/usr/bin/env bash
# InkReader Web 版免 Docker 初始化脚本（适用于 Linux 云服务器 / 沙盒环境）
# 用法：
#   1) 先复制 apps/server/.env.example 为 apps/server/.env，填好数据库、S3 和登录密码
#   2) 在项目根目录执行: bash deploy/setup.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> 检查 Node.js 版本（需要 >= 20）"
if ! command -v node >/dev/null 2>&1; then
  echo "未找到 node，请先安装 Node.js 20 或更高版本（例如通过 nvm / n 安装）"
  exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "当前 Node 版本为 $(node -v)，请升级到 Node.js >= 20"
  exit 1
fi
echo "Node $(node -v) / npm $(npm -v)"

if [ ! -f "apps/server/.env" ]; then
  echo "未找到 apps/server/.env，已从模板复制一份，请先编辑其中的 DATABASE_URL / S3 / APP_PASSWORD 后再运行本脚本"
  cp apps/server/.env.example apps/server/.env
  exit 1
fi

echo "==> 安装依赖"
npm install --no-audit --no-fund

echo "==> 同步数据库表结构并生成 Prisma Client"
(
  cd apps/server
  npx prisma migrate deploy
  npx prisma generate
)

echo "==> 构建前端与后端"
npm run build

echo ""
echo "完成！启动方式："
echo "  前台直接运行:   npm start"
echo "  或使用 PM2 守护: npm install -g pm2 && pm2 start deploy/ecosystem.config.cjs && pm2 save"
echo "服务默认监听 0.0.0.0:3000（可在 apps/server/.env 修改 PORT）"
