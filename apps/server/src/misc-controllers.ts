import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from './prisma.service';

@Controller('groups')
export class GroupsController {
  constructor(private prisma: PrismaService) {}

  @Get()
  list() {
    return this.prisma.bookGroup.findMany({ orderBy: { createdAt: 'asc' } });
  }

  @Post()
  async create(@Body() body: { name?: string }) {
    const name = (body?.name || '').trim();
    if (!name) throw new BadRequestException('分组名称不能为空');
    const existing = await this.prisma.bookGroup.findFirst({ where: { name } });
    if (existing) throw new BadRequestException('已存在同名分组');
    return this.prisma.bookGroup.create({
      data: { id: randomUUID(), name: name.slice(0, 50) },
    });
  }

  @Patch(':id')
  async rename(@Param('id') id: string, @Body() body: { name?: string }) {
    const name = (body?.name || '').trim();
    if (!name) throw new BadRequestException('分组名称不能为空');
    return this.prisma.bookGroup.update({
      where: { id },
      data: { name: name.slice(0, 50) },
    });
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    await this.prisma.$transaction([
      this.prisma.book.updateMany({ where: { groupId: id }, data: { groupId: '' } }),
      this.prisma.bookGroup.deleteMany({ where: { id } }),
    ]);
    return { ok: true };
  }
}

const DEFAULT_READER_SETTINGS = {
  fontSize: 18,
  lineHeight: 1.75,
  letterSpacing: 0.01,
  paraSpacing: 0.6,
  marginH: 22,
  marginV: 34,
  fontFamily: 'serif',
  textAlign: 'justify',
  themeIndex: 0,
  columnMode: 'auto',
};

export const READER_THEMES = [
  { name: '纸白', bg: '#F7F3EC', fg: '#2B2620', muted: '#9A9082', accent: '#8A6A4B' },
  { name: '米黄', bg: '#F1E5CB', fg: '#3B3225', muted: '#9C8E74', accent: '#8A6A4B' },
  { name: '护眼', bg: '#D7E6D3', fg: '#243024', muted: '#7C8E7C', accent: '#4A6B4A' },
  { name: '夜间', bg: '#1B1A18', fg: '#B9B2A6', muted: '#6B6459', accent: '#C9A77E' },
  { name: '纯黑', bg: '#000000', fg: '#A8A39A', muted: '#5C5850', accent: '#C9A77E' },
];

@Controller('settings')
export class SettingsController {
  constructor(private prisma: PrismaService) {}

  @Get('reader')
  async getReader() {
    const row = await this.prisma.setting.findUnique({ where: { key: 'reader' } });
    if (!row) return DEFAULT_READER_SETTINGS;
    try {
      return { ...DEFAULT_READER_SETTINGS, ...JSON.parse(row.value) };
    } catch {
      return DEFAULT_READER_SETTINGS;
    }
  }

  @Put('reader')
  async saveReader(@Body() body: Record<string, any>) {
    const current = await this.getReader();
    const next = { ...current, ...(body || {}) };
    next.fontSize = Math.min(34, Math.max(12, Number(next.fontSize) || 18));
    next.lineHeight = Math.min(2.6, Math.max(1.2, Number(next.lineHeight) || 1.75));
    next.letterSpacing = Math.min(0.2, Math.max(0, Number(next.letterSpacing) || 0));
    next.paraSpacing = Math.min(2, Math.max(0, Number(next.paraSpacing) || 0.6));
    next.marginH = Math.min(60, Math.max(8, Number(next.marginH) || 22));
    next.marginV = Math.min(80, Math.max(10, Number(next.marginV) || 34));
    next.themeIndex = Math.min(4, Math.max(0, Number(next.themeIndex) || 0));
    next.fontFamily = next.fontFamily === 'sans' ? 'sans' : 'serif';
    next.textAlign = next.textAlign === 'left' ? 'left' : 'justify';
    next.columnMode =
      next.columnMode === 'double' || next.columnMode === 'single' ? next.columnMode : 'auto';

    await this.prisma.setting.upsert({
      where: { key: 'reader' },
      create: { key: 'reader', value: JSON.stringify(next) },
      update: { value: JSON.stringify(next) },
    });
    return next;
  }

  // TTS 仅保存引擎参数与朗读偏好（JSON 配置），音频合成与播放完全在浏览器端完成
  @Get('tts')
  async getTts() {
    const row = await this.prisma.setting.findUnique({ where: { key: 'tts' } });
    if (!row) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  @Put('tts')
  async saveTts(@Body() body: Record<string, any>) {
    const value = JSON.stringify(body && typeof body === 'object' ? body : {});
    if (value.length > 4 * 1024 * 1024) {
      throw new BadRequestException('TTS 配置过大');
    }
    await this.prisma.setting.upsert({
      where: { key: 'tts' },
      create: { key: 'tts', value },
      update: { value },
    });
    return { ok: true };
  }
}
