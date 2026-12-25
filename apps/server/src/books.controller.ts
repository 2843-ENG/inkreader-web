import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { BooksService } from './books.service';

@Controller('books')
export class BooksController {
  constructor(private books: BooksService) {}

  @Get()
  list(@Query('groupId') groupId?: string, @Query('q') q?: string) {
    const gid = groupId === '__ungrouped__' ? '' : groupId;
    return this.books.list(gid, q);
  }

  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 200 * 1024 * 1024 },
    }),
  )
  upload(
    @UploadedFile() file: { buffer: Buffer; originalname: string; mimetype: string; size: number },
    @Body('groupId') groupId?: string,
  ) {
    return this.books.upload(file, groupId);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.books.find(id);
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: { title?: string; author?: string; groupId?: string },
  ) {
    return this.books.update(id, body || {});
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.books.remove(id);
  }

  @Get(':id/file.epub')
  @Header('Cache-Control', 'private, max-age=3600')
  async fileEpub(@Param('id') id: string): Promise<StreamableFile> {
    const f = await this.books.streamBook(id, 'epub');
    return new StreamableFile(f.stream, { type: f.contentType, length: f.contentLength });
  }

  @Get(':id/file.txt')
  @Header('Cache-Control', 'private, max-age=3600')
  async fileTxt(@Param('id') id: string): Promise<StreamableFile> {
    const f = await this.books.streamBook(id, 'txt');
    return new StreamableFile(f.stream, { type: f.contentType, length: f.contentLength });
  }

  @Get(':id/cover')
  @Header('Cache-Control', 'private, max-age=3600')
  async cover(@Param('id') id: string): Promise<StreamableFile> {
    const c = await this.books.streamCover(id);
    return new StreamableFile(c.stream, { type: c.contentType, length: c.contentLength });
  }

  @Get(':id/txt')
  getTxt(@Param('id') id: string) {
    return this.books.getTxtPayload(id);
  }

  @Get(':id/progress')
  getProgress(@Param('id') id: string) {
    return this.books.getProgress(id);
  }

  @Put(':id/progress')
  saveProgress(@Param('id') id: string, @Body() body: any) {
    return this.books.saveProgress(id, body || {});
  }

  @Get(':id/bookmarks')
  listBookmarks(@Param('id') id: string) {
    return this.books.listBookmarks(id);
  }

  @Post(':id/bookmarks')
  addBookmark(@Param('id') id: string, @Body() body: any) {
    return this.books.addBookmark(id, body || {});
  }

  @Delete(':id/bookmarks/:bookmarkId')
  removeBookmark(@Param('id') id: string, @Param('bookmarkId') bookmarkId: string) {
    return this.books.removeBookmark(id, bookmarkId);
  }
}
