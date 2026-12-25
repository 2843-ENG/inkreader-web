import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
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
    // Non-API static routes are public (frontend handles login redirect)
    const fullPath = (req.originalUrl || req.url || '').split('?')[0];
    if (!fullPath.startsWith('/api')) return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    const cookies = parseCookies(req.headers.cookie);
    if (verifyToken(cookies[COOKIE_NAME])) return true;
    throw new UnauthorizedException('未登录或会话已过期');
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
  login(@Body() body: { password?: string }, @Res({ passthrough: true }) res: Response) {
    if (!body || typeof body.password !== 'string' || !safeEqual(body.password, appPassword())) {
      throw new UnauthorizedException('密码错误');
    }
    res.cookie(COOKIE_NAME, createToken(), {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: MAX_AGE_SEC * 1000,
    });
    return { ok: true };
  }

  @Post('logout')
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return { ok: true };
  }
}
