import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpException,
  HttpStatus,
  Injectable,
  Post,
  Req,
  Res,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import { BooksController } from './books.controller';
import { GroupsController, SettingsController } from './misc-controllers';

// 登录失败限流：每 IP 60 秒内最多允许 5 次失败，超过返回 429
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const loginFailures = new Map<string, number[]>();

const COOKIE_NAME = 'ink_session';
const MAX_AGE_SEC = 30 * 24 * 3600; // 30 days

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

function secret(): string {
  return process.env.SECRET_KEY || 'inkreader-default-dev-secret-change-me';
}

function appPassword(): string {
  return process.env.APP_PASSWORD || 'inkreader123';
}

function hmac(value: string): string {
  return createHmac('sha256', secret()).update(value).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function createToken(): string {
  const ts = Date.now().toString();
  return `${ts}.${hmac(ts)}`;
}

function verifyToken(token?: string): boolean {
  if (!token) return false;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return false;
  const ts = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!safeEqual(hmac(ts), sig)) return false;
  const age = Date.now() - Number(ts);
  return Number.isFinite(age) && age >= 0 && age < MAX_AGE_SEC * 1000;
}

export function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    // 1) 命中业务/认证控制器方法但未标 @Public：无论 URL 大小写或前缀如何，一律要求登录
    const isProtectedHandler = PROTECTED_CONTROLLERS.includes(context.getClass());
    // 2) URL 路径兜底：忽略大小写匹配 /api 前缀
    const fullPath = (req.originalUrl || req.url || '').split('?')[0].toLowerCase();
    const isApiPath = fullPath.startsWith('/api');
    if (!isProtectedHandler && !isApiPath) return true; // 纯静态资源 / SPA 前端路由

    const cookies = parseCookies(req.headers.cookie);
    if (verifyToken(cookies[COOKIE_NAME])) return true;
    throw new UnauthorizedException('未登录或会话已过期');
  }
}

function isHttpsRequest(req: Request): boolean {
  const xfp = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(xfp) ? xfp[0] : xfp || '').split(',')[0].trim().toLowerCase();
  return proto === 'https' || (req as any).secure === true || req.protocol === 'https';
}

function clientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function pruneLoginFailures(now: number): void {
  if (loginFailures.size < 2000) return;
  for (const [ip, arr] of loginFailures) {
    const alive = arr.filter((t) => now - t < LOGIN_WINDOW_MS);
    if (alive.length) loginFailures.set(ip, alive);
    else loginFailures.delete(ip);
  }
}

@Controller('auth')
export class AuthController {
  @Public()
  @Get('status')
  status(@Req() req: Request) {
    const cookies = parseCookies(req.headers.cookie);
    return { authenticated: verifyToken(cookies[COOKIE_NAME]) };
  }

  @Public()
  @Post('login')
  login(
    @Body() body: { password?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const now = Date.now();
    pruneLoginFailures(now);
    const ip = clientIp(req);
    const recent = (loginFailures.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX_FAILURES) {
      const retryAfter = Math.max(1, Math.ceil((recent[0] + LOGIN_WINDOW_MS - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      throw new HttpException('登录失败次数过多，请稍后再试', HttpStatus.TOO_MANY_REQUESTS);
    }

    if (!body || typeof body.password !== 'string' || !safeEqual(body.password, appPassword())) {
      recent.push(now);
      loginFailures.set(ip, recent);
      throw new UnauthorizedException('密码错误');
    }

    loginFailures.delete(ip);
    res.cookie(COOKIE_NAME, createToken(), {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttpsRequest(req),
      path: '/',
      maxAge: MAX_AGE_SEC * 1000,
    });
    return { ok: true };
  }

  @Public()
  @Post('logout')
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE_NAME, { path: '/', secure: isHttpsRequest(req), sameSite: 'lax' });
    return { ok: true };
  }
}

const PROTECTED_CONTROLLERS: any[] = [
  AuthController,
  BooksController,
  GroupsController,
  SettingsController,
];
