import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { existsSync } from 'fs';
import { join } from 'path';
import { PrismaService } from './prisma.service';
import { S3Service } from './s3.service';
import { TxtStore } from './txt-store';
import { BooksService } from './books.service';
import { BooksController } from './books.controller';
import { GroupsController, SettingsController } from './misc-controllers';
import { AuthController, AuthGuard } from './auth';

function resolveWebDist(): string {
  if (process.env.WEB_DIST_PATH && existsSync(process.env.WEB_DIST_PATH)) {
    return process.env.WEB_DIST_PATH;
  }
  // dist/main.js 位于 apps/server/dist -> 同级 apps/web/dist
  const candidates = [
    join(__dirname, '..', '..', 'web', 'dist'),
    join(process.cwd(), 'apps', 'web', 'dist'),
    join(process.cwd(), 'web', 'dist'),
    join(process.cwd(), 'dist', 'public'),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, 'index.html'))) return c;
  }
  return candidates[0];
}

const webDist = resolveWebDist();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['apps/server/.env', '.env'],
    }),
    ...(existsSync(webDist)
      ? [
          ServeStaticModule.forRoot({
            rootPath: webDist,
            exclude: ['/api/(.*)'],
          }),
        ]
      : []),
  ],
  controllers: [AuthController, BooksController, GroupsController, SettingsController],
  providers: [
    PrismaService,
    S3Service,
    TxtStore,
    BooksService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
