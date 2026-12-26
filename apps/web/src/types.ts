export interface Book {
  id: string;
  title: string;
  author: string;
  format: 'epub' | 'txt' | string;
  sizeBytes: number;
  addedAt: string;
  lastReadAt: string | null;
  totalChars: number;
  chunkCount: number;
  chapterCount: number;
  progressPercent: number;
  progressLabel: string;
  finished: boolean;
  groupId: string;
  hasCover: boolean;
  coverUrl: string | null;
  fileUrl: string;
}

export interface BookGroup {
  id: string;
  name: string;
  createdAt: string;
}

export interface Bookmark {
  id: string;
  bookId: string;
  locator: string;
  label: string;
  percent: number;
  createdAt: string;
}

export interface ProgressRow {
  bookId: string;
  locator: string;
  percent: number;
  chapter: string;
  updatedAt: string;
}

export interface ReaderSettings {
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  paraSpacing: number;
  marginH: number;
  marginV: number;
  fontFamily: 'serif' | 'sans' | string;
  textAlign: string;
  themeIndex: number;
  columnMode: 'auto' | 'single' | 'double';
}

export interface ReaderTheme {
  name: string;
  bg: string;
  fg: string;
  muted: string;
  accent: string;
}

export const READER_THEMES: ReaderTheme[] = [
  { name: '纸白', bg: '#F7F3EC', fg: '#2B2620', muted: '#9A9082', accent: '#8A6A4B' },
  { name: '米黄', bg: '#F1E5CB', fg: '#3B3225', muted: '#9C8E74', accent: '#8A6A4B' },
  { name: '护眼', bg: '#D7E6D3', fg: '#243024', muted: '#7C8E7C', accent: '#4A6B4A' },
  { name: '夜间', bg: '#1B1A18', fg: '#B9B2A6', muted: '#6B6459', accent: '#C9A77E' },
  { name: '纯黑', bg: '#000000', fg: '#A8A39A', muted: '#5C5850', accent: '#C9A77E' },
];

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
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

export interface TocItem {
  label: string;
  href?: string;
  percent?: number;
  level: number;
}

export interface TxtChunkMeta {
  chapterIndex: number;
  chapterTitle: string;
  charStart: number;
  charEnd: number;
  heading: boolean;
}

export interface TxtPayload {
  bookId: string;
  title: string;
  encoding: string;
  text: string;
  totalChars: number;
  chunkCount: number;
  chapterCount: number;
  chapters: { title: string; start: number }[];
  chunks: TxtChunkMeta[];
}
