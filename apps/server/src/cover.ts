/**
 * 为 TXT 或无封面 EPUB 生成简洁的纸质风格 SVG 封面。
 */
const PALETTES = [
  { bg: '#E8DCC8', accent: '#8A6A4B', text: '#3B2F23' },
  { bg: '#D7E6D3', accent: '#4A6B4A', text: '#243024' },
  { bg: '#E4D7DC', accent: '#8E5A6B', text: '#3A2830' },
  { bg: '#D7DFEC', accent: '#4C648C', text: '#232E42' },
  { bg: '#E8D5C5', accent: '#9C6243', text: '#3B251A' },
  { bg: '#EFE8D8', accent: '#9A7B36', text: '#3E3420' },
];

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapTitle(title: string, maxCharsPerLine = 7, maxLines = 4): string[] {
  const clean = title.replace(/\s+/g, ' ').trim() || '未命名';
  const lines: string[] = [];
  let current = '';
  for (const ch of clean) {
    // Treat ASCII narrower so English titles fit nicely
    const width = ch.charCodeAt(0) < 128 ? 0.55 : 1;
    const curWidth = current.split('').reduce((acc, c) => acc + (c.charCodeAt(0) < 128 ? 0.55 : 1), 0);
    if (curWidth + width > maxCharsPerLine && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines) break;
    } else {
      current += ch;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  if (lines.length === 0) lines.push(clean.slice(0, maxCharsPerLine));
  return lines;
}

export function generateSvgCover(title: string, author: string): Buffer {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  const p = PALETTES[hash % PALETTES.length];
  const lines = wrapTitle(title, 7, 4);
  const startY = lines.length <= 2 ? 230 : lines.length === 3 ? 195 : 165;
  const lineHeight = 66;

  const tspans = lines
    .map(
      (line, i) =>
        `<text x="105" y="${startY + i * lineHeight}" font-family="'Noto Serif CJK SC','Source Han Serif SC','Songti SC','SimSun',serif" font-size="46" font-weight="700" fill="${p.text}">${escapeXml(line)}</text>`,
    )
    .join('\n');

  const authorLine = author
    ? `<text x="105" y="500" font-family="'Noto Sans CJK SC','PingFang SC','Microsoft YaHei',sans-serif" font-size="22" fill="${p.text}" opacity="0.75">${escapeXml(author.slice(0, 18))}</text>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="560" viewBox="0 0 400 560">
  <rect width="400" height="560" rx="12" fill="${p.bg}"/>
  <rect x="28" y="28" width="344" height="504" rx="6" fill="none" stroke="${p.accent}" stroke-opacity="0.35" stroke-width="1.5"/>
  <rect x="68" y="130" width="4" height="${Math.max(110, lines.length * lineHeight - 8)}" fill="${p.accent}"/>
  ${tspans}
  ${authorLine}
  <line x1="105" y1="455" x2="190" y2="455" stroke="${p.accent}" stroke-width="2"/>
  <text x="105" y="485" font-family="sans-serif" font-size="14" letter-spacing="3" fill="${p.accent}" opacity="0.8">墨阅 INKREADER</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}
