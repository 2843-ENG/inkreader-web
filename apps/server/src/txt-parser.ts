/**
 * TXT 解析引擎（从 Kotlin TxtParser.kt 1:1 移植）
 * 注意：JS 字符串 length / substring 与 Kotlin/JVM 一样按 UTF-16 code unit 计，
 * 因此这里的字符偏移与前端 reader.js 的分页偏移完全一致。
 */

export interface Chapter {
  title: string;
  start: number;
}

export interface Chunk {
  chapterIndex: number;
  chapterTitle: string;
  charStart: number;
  charEnd: number;
  heading: boolean;
}

export interface ChunkPayload extends Chunk {
  index: number;
  text: string;
}

export interface ParsedTxt {
  text: string;
  encoding: string;
  chapters: Chapter[];
  chunks: Chunk[];
}

export const CHUNK_SIZE = 6000;

function decode(bytes: Buffer): { text: string; encoding: string } {
  const n = bytes.length;
  if (n >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: bytes.subarray(3).toString('utf8'), encoding: 'UTF-8' };
  }
  if (n >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16LE' };
  }
  if (n >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16BE' };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, encoding: 'UTF-8' };
  } catch {
    // ignore
  }
  return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'GB18030' };
}

const chapterPatterns = [
  /^第\s*[0-9０-９零〇一二三四五六七八九十百千万两]{1,12}\s*[章节節回卷篇集幕话話](\s|$|[:：·.、,，-]).{0,40}$/,
  /^(序章|序言|自序|楔子|引子|前言|后记|後記|尾声|尾聲|终章|終章|番外|附录|附錄|外传|外傳|正文)(\s|$|[:：·.、]).{0,40}$/,
  /^(Chapter|CHAPTER|Part|PART|Book|BOOK)\s+[0-9IVXLCDMivxlcdm]{1,8}(\s|$|[:：.、]).{0,50}$/,
  /^[（(]?[0-9]{1,3}[）)]\s*\S.{0,30}$/,
];

function isChapterTitle(line: string): boolean {
  if (line.length === 0 || line.length > 48) return false;
  const last = line[line.length - 1];
  if (last === '。' || last === '，' || last === ',' || last === '.' || last === '；') return false;
  return chapterPatterns.some((p) => p.test(line));
}

function findChapters(text: string): Chapter[] {
  const found: Chapter[] = [];
  let lineStart = 0;
  const n = text.length;
  while (lineStart < n) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd < 0) lineEnd = n;
    const raw = text.substring(lineStart, lineEnd).trim();
    if (raw && isChapterTitle(raw)) {
      const last = found[found.length - 1];
      if (!last || lineStart - last.start >= 120) {
        found.push({ title: raw, start: lineStart });
      }
    }
    lineStart = lineEnd + 1;
  }
  if (found.length === 0) {
    return [{ title: '正文', start: 0 }];
  }
  if (found[0].start > 0) {
    found.unshift({ title: '正文', start: 0 });
  }
  return found;
}

function buildChunks(text: string, chapters: Chapter[]): Chunk[] {
  const out: Chunk[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const end = i + 1 < chapters.length ? chapters[i + 1].start : text.length;
    if (end <= ch.start) {
      out.push({ chapterIndex: i, chapterTitle: ch.title, charStart: ch.start, charEnd: ch.start, heading: true });
      continue;
    }
    let s = ch.start;
    let first = true;
    while (s < end) {
      let e = Math.min(s + CHUNK_SIZE, end);
      if (e < end) {
        const nl = text.lastIndexOf('\n', e - 1);
        if (nl > s + CHUNK_SIZE / 2) e = nl + 1;
      }
      out.push({ chapterIndex: i, chapterTitle: ch.title, charStart: s, charEnd: e, heading: first });
      s = e;
      first = false;
    }
  }
  return out;
}

export function parseTxt(bytes: Buffer): ParsedTxt {
  const { text, encoding } = decode(bytes);
  const chapters = findChapters(text);
  const chunks = buildChunks(text, chapters);
  return { text, encoding, chapters, chunks };
}

export function buildChunkPayload(parsed: ParsedTxt, index: number): ChunkPayload | null {
  const c = parsed.chunks[index];
  if (!c) return null;
  const text = c.charEnd > c.charStart ? parsed.text.substring(c.charStart, c.charEnd) : '';
  return {
    index,
    text,
    charStart: c.charStart,
    charEnd: c.charEnd,
    chapterIndex: c.chapterIndex,
    chapterTitle: c.chapterTitle,
    heading: c.heading,
  };
}
