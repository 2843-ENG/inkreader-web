import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Book } from '@prisma/client';
import { Readable } from 'stream';
import { PrismaService } from './prisma.service';
import { S3Service } from './s3.service';
import { TxtStore } from './txt-store';
import { readEpubMeta } from './epub-meta';
import { generateSvgCover } from './cover';

export function fixUploadFilename(name: string): string {
  if (/[\u0080-\u00ff]/.test(name)) {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd')) return decoded;
  }
  return name;
}

function titleFromFilename(name: string): string {
  const base = name.replace(/\.[^.]+$/, '');
  const cleaned = base.replace(/_+/g, ' ').trim();
  return cleaned || name;
}

function safeName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '_').trim();
  return cleaned || 'untitled';
}

@Injectable()
export class BooksService implements OnModuleInit {
  constructor(
    private prisma: PrismaService,
    private s3: S3Service,
    private txtStore: TxtStore,
  ) {}

  async onModuleInit() {
    // 服务启动时用当前版式重绘一次存量生成型 SVG 封面，自动修复旧封面的排版问题
    try {
      const books = await this.prisma.book.findMany({
        select: { title: true, author: true, coverS3Key: true },
      });
      for (const b of books) {
        if (!b.coverS3Key || !b.coverS3Key.endsWith('.svg')) continue;
        try {
          await this.s3.upload(
            b.coverS3Key,
            generateSvgCover(b.title, b.author),
            'image/svg+xml',
          );
        } catch {
          // 单张封面重绘失败不影响启动与其余书籍
        }
      }
    } catch {
      // 启动阶段 DB 暂不可达时跳过，不影响服务启动
    }
  }

  toDto(book: Book) {
    // SVG 封面内容随标题/作者/版式变化，URL 带上内容哈希做缓存破坏，
    // 避免浏览器按 max-age=3600 一直显示旧的同名封面。
    const isSvg = Boolean(book.coverS3Key && book.coverS3Key.endsWith('.svg'));
    const rev = isSvg
      ? createHash('md5')
          .update(`${book.title}|${book.author}|svg-v4`)
          .digest('hex')
          .slice(0, 8)
      : '';
    return {
      id: book.id,
      title: book.title,
      author: book.author,
      format: book.format,
      sizeBytes: book.sizeBytes,
      addedAt: book.addedAt.toISOString(),
      lastReadAt: book.lastReadAt ? book.lastReadAt.toISOString() : null,
      totalChars: book.totalChars,
      chunkCount: book.chunkCount,
      chapterCount: book.chapterCount,
      progressPercent: book.progressPercent,
      progressLabel: book.progressLabel,
      finished: book.finished,
      groupId: book.groupId,
      hasCover: Boolean(book.coverS3Key),
      coverUrl: book.coverS3Key
        ? `/api/books/${book.id}/cover${isSvg ? `?v=${rev}` : ''}`
        : null,
      fileUrl: `/api/books/${book.id}/file.${book.format}`,
    };
  }

  async list(groupId?: string, query?: string) {
    const books = await this.prisma.book.findMany({
      orderBy: [
        { lastReadAt: { sort: 'desc', nulls: 'last' } },
        { addedAt: 'desc' },
      ],
      where: groupId !== undefined ? { groupId } : undefined,
    });
    let dtos = books.map((b) => this.toDto(b));
    if (query && query.trim()) {
      const q = query.trim().toLowerCase();
      dtos = dtos.filter(
        (b) => b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q),
      );
    }
    return dtos;
  }

  async findEntity(id: string): Promise<Book> {
    const book = await this.prisma.book.findUnique({ where: { id } });
    if (!book) throw new NotFoundException('书籍不存在');
    return book;
  }

  async find(id: string) {
    return this.toDto(await this.findEntity(id));
  }

  async upload(
    file: { buffer: Buffer; originalname: string; mimetype: string; size: number },
    groupId?: string,
  ) {
    if (!file || !file.buffer) throw new BadRequestException('缺少上传文件');
    const displayName = fixUploadFilename(file.originalname || '未命名');
    const ext = displayName.includes('.') ? displayName.split('.').pop()!.toLowerCase() : '';
    let format = '';
    if (ext === 'epub' || (file.mimetype || '').includes('epub')) format = 'epub';
    else if (ext === 'txt' || (file.mimetype || '').startsWith('text/')) format = 'txt';
    if (!format) throw new BadRequestException('只支持 EPUB 与 TXT 文件');

    if (groupId) {
      const g = await this.prisma.bookGroup.findUnique({ where: { id: groupId } });
      if (!g) groupId = '';
    }

    const id = randomUUID();
    const s3Key = await this.s3.upload(
      `books/${id}.${format}`,
      file.buffer,
      format === 'epub' ? 'application/epub+zip' : 'text/plain; charset=utf-8',
    );

    let title = titleFromFilename(displayName);
    let author = '';
    let coverS3Key: string | null = null;
    let totalChars = 0;
    let chunkCount = 0;
    let chapterCount = 0;

    try {
      if (format === 'epub') {
        const meta = await readEpubMeta(file.buffer);
        if (meta.title.trim()) title = meta.title.trim();
        if (meta.author.trim()) author = meta.author.trim();
        if (meta.cover && meta.cover.length > 0) {
          const mime = meta.coverExt === 'png' ? 'image/png' : meta.coverExt === 'webp' ? 'image/webp' : meta.coverExt === 'gif' ? 'image/gif' : 'image/jpeg';
          coverS3Key = await this.s3.upload(`covers/${id}.${meta.coverExt}`, meta.cover, mime);
        } else {
          coverS3Key = await this.s3.upload(`covers/${id}.svg`, generateSvgCover(title, author), 'image/svg+xml');
        }
      } else {
        const parsed = this.txtStore.loadFromBuffer(id, file.buffer);
        totalChars = parsed.text.length;
        chunkCount = parsed.chunks.length;
        chapterCount = parsed.chapters.length;
        coverS3Key = await this.s3.upload(`covers/${id}.svg`, generateSvgCover(title, author), 'image/svg+xml');
      }
    } catch (e: any) {
      // clean up uploaded original file on failure
      await this.s3.remove(s3Key).catch(() => undefined);
      throw new BadRequestException(`导入失败：${e?.message || '文件解析错误'}`);
    }

    const book = await this.prisma.book.create({
      data: {
        id,
        title: safeName(title).slice(0, 200) === title ? title : title,
        author,
        format,
        s3Key,
        coverS3Key,
        sizeBytes: file.size || file.buffer.length,
        totalChars,
        chunkCount,
        chapterCount,
        groupId: groupId || '',
      },
    });
    return { book: this.toDto(book), replaced: false };
  }

  async update(id: string, patch: { title?: string; author?: string; groupId?: string }) {
    const current = await this.findEntity(id);
    if (patch.groupId !== undefined && patch.groupId !== '') {
      const g = await this.prisma.bookGroup.findUnique({ where: { id: patch.groupId } });
      patch.groupId = g ? g.id : '';
    }
    const data: any = {};
    if (patch.title !== undefined && patch.title.trim()) data.title = patch.title.trim();
    if (patch.author !== undefined) data.author = patch.author.trim();
    if (patch.groupId !== undefined) data.groupId = patch.groupId;

    // 生成型 SVG 封面上印有标题与作者，编辑后同步重绘并覆盖原 S3 对象
    const nextTitle = data.title !== undefined ? data.title : current.title;
    const nextAuthor = data.author !== undefined ? data.author : current.author;
    if (
      current.coverS3Key &&
      current.coverS3Key.endsWith('.svg') &&
      (nextTitle !== current.title || nextAuthor !== current.author)
    ) {
      await this.s3.upload(
        current.coverS3Key,
        generateSvgCover(nextTitle, nextAuthor),
        'image/svg+xml',
      );
    }

    const updated = await this.prisma.book.update({ where: { id }, data });
    return this.toDto(updated);
  }

  async remove(id: string) {
    const book = await this.findEntity(id);
    await this.prisma.book.delete({ where: { id } });
    this.txtStore.evict(id);
    await Promise.all([
      this.s3.remove(book.s3Key).catch(() => undefined),
      this.s3.remove(book.coverS3Key).catch(() => undefined),
    ]);
    return { ok: true };
  }

  async streamBook(id: string, expectedFormat: string) {
    const book = await this.findEntity(id);
    if (book.format !== expectedFormat) {
      throw new BadRequestException(`书籍格式为 ${book.format}，不支持按 ${expectedFormat} 读取`);
    }
    const res = await this.s3.get(book.s3Key);
    return {
      stream: toReadable(res.Body),
      contentType: book.format === 'epub' ? 'application/epub+zip' : 'text/plain; charset=utf-8',
      contentLength: res.ContentLength,
      etag: res.ETag,
    };
  }

  async streamCover(id: string) {
    const book = await this.findEntity(id);
    if (!book.coverS3Key) throw new NotFoundException('无封面');
    const res = await this.s3.get(book.coverS3Key);
    const ct = book.coverS3Key.endsWith('.png')
      ? 'image/png'
      : book.coverS3Key.endsWith('.webp')
        ? 'image/webp'
        : book.coverS3Key.endsWith('.svg')
          ? 'image/svg+xml'
          : 'image/jpeg';
    return {
      stream: toReadable(res.Body),
      contentType: res.ContentType || ct,
      contentLength: res.ContentLength,
    };
  }

  async getTxtPayload(id: string) {
    const book = await this.findEntity(id);
    if (book.format !== 'txt') throw new BadRequestException('不是 TXT 书籍');
    let parsed = this.txtStore.get(id);
    if (!parsed) {
      const bytes = await this.s3.getBuffer(book.s3Key);
      parsed = this.txtStore.loadFromBuffer(id, bytes);
    }
    return {
      bookId: id,
      title: book.title,
      encoding: parsed.encoding,
      text: parsed.text,
      totalChars: parsed.text.length,
      chunkCount: parsed.chunks.length,
      chapterCount: parsed.chapters.length,
      chapters: parsed.chapters,
      chunks: parsed.chunks,
    };
  }

  async getProgress(id: string) {
    await this.findEntity(id);
    const p = await this.prisma.progress.findUnique({ where: { bookId: id } });
    return p
      ? {
          bookId: p.bookId,
          locator: p.locator,
          percent: p.percent,
          chapter: p.chapter,
          updatedAt: p.updatedAt.toISOString(),
        }
      : null;
  }

  async saveProgress(id: string, body: { locator?: unknown; percent?: number; chapter?: string }) {
    await this.findEntity(id);
    const locator =
      typeof body.locator === 'string' ? body.locator : JSON.stringify(body.locator ?? {});
    const percent = Math.min(1, Math.max(0, Number(body.percent) || 0));
    const chapter = (body.chapter || '').slice(0, 200);
    const now = new Date();

    const [p, b] = await this.prisma.$transaction([
      this.prisma.progress.upsert({
        where: { bookId: id },
        create: { bookId: id, locator, percent, chapter, updatedAt: now },
        update: { locator, percent, chapter, updatedAt: now },
      }),
      this.prisma.book.update({
        where: { id },
        data: {
          lastReadAt: now,
          progressPercent: percent,
          progressLabel: chapter || (percent > 0 ? `${(percent * 100).toFixed(1)}%` : ''),
          finished: percent >= 0.995,
        },
      }),
    ]);
    return {
      bookId: p.bookId,
      locator: p.locator,
      percent: p.percent,
      chapter: p.chapter,
      updatedAt: p.updatedAt.toISOString(),
      progressPercent: b.progressPercent,
      progressLabel: b.progressLabel,
    };
  }

  async listBookmarks(id: string) {
    await this.findEntity(id);
    const list = await this.prisma.bookmark.findMany({
      where: { bookId: id },
      orderBy: { percent: 'asc' },
    });
    return list.map((b) => ({
      id: b.id,
      bookId: b.bookId,
      locator: b.locator,
      label: b.label,
      percent: b.percent,
      createdAt: b.createdAt.toISOString(),
    }));
  }

  async addBookmark(id: string, body: { locator?: unknown; label?: string; percent?: number }) {
    await this.findEntity(id);
    const locator =
      typeof body.locator === 'string' ? body.locator : JSON.stringify(body.locator ?? {});
    const bookmark = await this.prisma.bookmark.create({
      data: {
        id: randomUUID(),
        bookId: id,
        locator,
        label: (body.label || '书签').slice(0, 200),
        percent: Math.min(1, Math.max(0, Number(body.percent) || 0)),
      },
    });
    return {
      id: bookmark.id,
      bookId: bookmark.bookId,
      locator: bookmark.locator,
      label: bookmark.label,
      percent: bookmark.percent,
      createdAt: bookmark.createdAt.toISOString(),
    };
  }

  async removeBookmark(id: string, bookmarkId: string) {
    await this.findEntity(id);
    await this.prisma.bookmark.deleteMany({ where: { id: bookmarkId, bookId: id } });
    return { ok: true };
  }
}

function toReadable(body: any): Readable {
  if (body instanceof Readable) return body;
  if (body && typeof body.pipe === 'function') return body as Readable;
  return Readable.from(body as AsyncIterable<Buffer>);
}
