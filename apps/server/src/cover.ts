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

/** 估算单个字符在粗体衬线下的字宽（以 1em 为单位，取偏保守值防止估算偏小导致溢出） */
function charEm(ch: string): number {
  const code = ch.codePointAt(0) || 0;
  if (code > 0x2e80 || ch === '，' || ch === '。' || ch === '…') return 1;
  if (ch === ' ') return 0.34;
  if (/^[iljI.,;:!|'`]$/.test(ch)) return 0.36; // 注意区分大小写，L/J 不算窄字符
  if (/^[tfr()-]$/.test(ch)) return 0.46;
  if (/^[mwMW@%&]$/.test(ch)) return 1.0;
  if (/^[A-Z]$/.test(ch)) return 0.8;
  if (/^[0-9]$/.test(ch)) return 0.62;
  return 0.63; // 其余小写字母（粗体衬线平均约 0.58em，留 8% 余量）
}

function textUnits(s: string): number {
  let u = 0;
  for (const ch of s) u += charEm(ch);
  return u;
}

/**
 * 按视觉宽度折行（maxUnits 为可用宽度折合的字数单位，1 单位 = 1em）：
 * - 英文优先在空格或连字符「之后」断行，避免把单词从中间切开
 * - 单个超长无空格 token 才按字符硬切，且保留剩余字符不丢字
 * - 超出 maxLines 时用省略号收尾
 */
function wrapTitle(title: string, maxUnits: number, maxLines = 4): string[] {
  const clean = title.replace(/\s+/g, ' ').trim() || '未命名';
  const tokens = clean.match(/[A-Za-z0-9]+(?:['.][A-Za-z0-9]+)*-?|\s+|./gu) || [clean];
  let rest = tokens.slice();

  const lines: string[] = [];
  while (rest.length > 0 && lines.length < maxLines) {
    while (rest.length > 0 && /^\s+$/.test(rest[0])) rest.shift();
    if (rest.length === 0) break;

    const budget = lines.length === maxLines - 1 ? maxUnits - 1.0 : maxUnits;
    let cur = '';
    let consumed = 0;
    let carry = '';

    for (let i = 0; i < rest.length; i++) {
      const tok = rest[i];
      if (textUnits(cur) + textUnits(tok) <= budget) {
        cur += tok;
        consumed++;
        continue;
      }
      if (cur === '') {
        // 行首就是一个超预算的超长 token：按字符填入，剩余部分放回队列
        let piece = '';
        let charsUsed = 0;
        for (const ch of tok) {
          if (textUnits(piece + ch) > budget && piece) break;
          piece += ch;
          charsUsed++;
        }
        cur = piece;
        carry = Array.from(tok).slice(charsUsed).join('');
        consumed = 1;
      }
      break;
    }

    cur = cur.trimEnd();
    rest = rest.slice(consumed);
    if (carry) rest.unshift(carry);
    lines.push(cur || rest.shift() || '');

    if (lines.length === maxLines && rest.join('').trim()) {
      let last = lines[lines.length - 1];
      while (last && textUnits(last + '…') > maxUnits) last = last.slice(0, -1);
      lines[lines.length - 1] = last + '…';
    }
  }

  return lines.length ? lines : ['未命名'];
}

/** 按视觉宽度截断作者名（中文按 1 计，ASCII 按 0.55 计），避免超出内框右边界 */
function truncateAuthor(name: string, maxUnits = 12): string {
  const clean = name.replace(/\s+/g, ' ').trim();
  let units = 0;
  let out = '';
  for (const ch of clean) {
    const w = ch.charCodeAt(0) < 128 ? 0.55 : 1;
    if (units + w > maxUnits) return out.trimEnd() + '…';
    units += w;
    out += ch;
  }
  return out;
}

export function generateSvgCover(title: string, author: string): Buffer {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  const p = PALETTES[hash % PALETTES.length];

  // 标题 x=105，内框右边线 x=372；限制文字右边缘 ≤ 338（距内框线 34px），安全余量充足。
  // 画布 400 宽，文字起点 105，可用宽度预算 233px。
  const maxTextWidthPx = 233;
  // 先试 46px 能否在 4 行内折完；若排满 4 行再降到 40 / 35，尽量用大字号且少折行呈现
  let fontSize = 46;
  let lines = wrapTitle(title, maxTextWidthPx / 46, 4);
  for (const candidate of [40, 35]) {
    if (lines.length < 4) break;
    const smallerLines = wrapTitle(title, maxTextWidthPx / candidate, 4);
    if (smallerLines.length < lines.length) {
      fontSize = candidate;
      lines = smallerLines;
    }
  }
  // 最后一道保险：按本组最长行估算宽度收缩字号（最低 28px），确保任何情况下都不越界
  const widestUnits = Math.max(...lines.map((l) => textUnits(l)), 1);
  fontSize = Math.max(28, Math.min(fontSize, Math.floor(maxTextWidthPx / widestUnits)));
  const lineHeight = Math.round(fontSize * 1.44);
  const startY =
    lines.length === 1 ? 250 : lines.length === 2 ? 230 : lines.length === 3 ? 205 : 178;

  const tspans = lines
    .map(
      (line, i) =>
        `<text x="105" y="${startY + i * lineHeight}" font-family="'Noto Serif CJK SC','Source Han Serif SC','Songti SC','SimSun',serif" font-size="${fontSize}" font-weight="700" fill="${p.text}">${escapeXml(line)}</text>`,
    )
    .join('\n');

  // 画布比例 400/588 ≈ 0.68，与书架 .book-cover-box 的 aspect-ratio: 0.68 对齐，
  // object-fit: cover 不再左右/上下裁切内框。
  // 底部三段清晰分层：作者 y=450 → 短横线 y=490 → 品牌字 y=520，内框底边 y=560。
  const authorText = truncateAuthor(author || '', 12);
  const authorLine = authorText
    ? `<text x="105" y="450" font-family="'Noto Sans CJK SC','PingFang SC','Microsoft YaHei',sans-serif" font-size="20" fill="${p.text}" opacity="0.78">${escapeXml(authorText)}</text>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="588" viewBox="0 0 400 588">
  <rect width="400" height="588" rx="12" fill="${p.bg}"/>
  <rect x="28" y="28" width="344" height="532" rx="6" fill="none" stroke="${p.accent}" stroke-opacity="0.35" stroke-width="1.5"/>
  <rect x="68" y="130" width="4" height="${Math.max(110, lines.length * lineHeight - 8)}" fill="${p.accent}"/>
  ${tspans}
  ${authorLine}
  <line x1="105" y1="490" x2="180" y2="490" stroke="${p.accent}" stroke-width="2"/>
  <text x="105" y="520" font-family="sans-serif" font-size="13" letter-spacing="2.5" fill="${p.accent}" opacity="0.8">墨阅 INKREADER</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}
