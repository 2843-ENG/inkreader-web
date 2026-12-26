import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import * as express from 'express';
import compression = require('compression');
import { AppModule } from './app.module';

function isAllowedOrigin(origin: string | undefined, req: any): boolean {
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    const host = String(req.headers.host || '').toLowerCase();
    if (originHost && (originHost === host || (fwdHost && originHost === fwdHost))) {
      return true; // 同源（含反向代理透传域名）
    }
  } catch {
    return false;
  }
  // 额外白名单：通过环境变量 CORS_ORIGIN 配置（逗号分隔完整 Origin）
  const extra = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/\/$/, ''))
    .filter(Boolean);
  return extra.includes(origin.toLowerCase().replace(/\/$/, ''));
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const instance = app.getHttpAdapter().getInstance();
  // 开启路由大小写敏感（使 /API/books 不再命中 /api 路由）并隐藏 Express 指纹
  instance.set('case sensitive routing', true);
  instance.disable('x-powered-by');
  // 位于 cloudflared / nginx 等单层反向代理之后，正确识别客户端 IP 用于登录限流
  instance.set('trust proxy', 1);

  // CORS 白名单 + 非规范大小写 /api 路径拦截（仅同源与显式配置来源放行跨域读取）
  app.use((req: any, res: any, next: any) => {
    const rawPath = String(req.originalUrl || req.url || '').split('?')[0];
    if (/^\/api/i.test(rawPath) && !rawPath.startsWith('/api')) {
      res.status(404).json({ statusCode: 404, message: 'Not Found' });
      return;
    }

    const origin = req.headers.origin;
    const allowed = isAllowedOrigin(origin, req);
    if (origin && allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        req.headers['access-control-request-headers'] || 'Content-Type, Authorization',
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(origin && allowed ? 204 : origin ? 403 : 204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: true, limit: '8mb' }));
  app.use(compression());
  app.setGlobalPrefix('api');

  const port = Number(process.env.PORT || 3000);
  await app.listen(port, '0.0.0.0');
  Logger.log(`InkReader Web 服务已启动: http://0.0.0.0:${port}`, 'Bootstrap');
}

bootstrap();
