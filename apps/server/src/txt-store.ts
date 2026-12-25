import { Injectable } from '@nestjs/common';
import { ParsedTxt, buildChunkPayload, parseTxt } from './txt-parser';

/**
 * TXT 内存缓存（LRU，最多缓存 3 本），与 Android 端 TxtStore 一致。
 */
@Injectable()
export class TxtStore {
  private cache = new Map<string, ParsedTxt>();

  put(bookId: string, parsed: ParsedTxt): void {
    if (this.cache.has(bookId)) this.cache.delete(bookId);
    this.cache.set(bookId, parsed);
    while (this.cache.size > 3) {
      const eldest = this.cache.keys().next().value;
      if (eldest !== undefined) this.cache.delete(eldest);
      else break;
    }
  }

  loadFromBuffer(bookId: string, bytes: Buffer): ParsedTxt {
    const parsed = parseTxt(bytes);
    this.put(bookId, parsed);
    return parsed;
  }

  get(bookId: string): ParsedTxt | undefined {
    const hit = this.cache.get(bookId);
    if (!hit) return undefined;
    // refresh LRU position
    this.cache.delete(bookId);
    this.cache.set(bookId, hit);
    return hit;
  }

  evict(bookId: string): void {
    this.cache.delete(bookId);
  }

  chunkJson(bookId: string, index: number): string | null {
    const parsed = this.get(bookId);
    if (!parsed) return null;
    const payload = buildChunkPayload(parsed, index);
    return payload ? JSON.stringify(payload) : null;
  }
}
