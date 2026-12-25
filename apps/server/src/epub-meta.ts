import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';

export interface EpubMetaResult {
  title: string;
  author: string;
  cover?: Buffer;
  coverExt: string;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  textNodeName: '#text',
});

function toText(val: unknown): string {
  if (val == null) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val).trim();
  if (Array.isArray(val)) {
    for (const item of val) {
      const t = toText(item);
      if (t) return t;
    }
    return '';
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('#text' in obj) return toText(obj['#text']);
  }
  return '';
}

function toArray<T>(val: T | T[] | undefined | null): T[] {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

function normalizePath(baseDir: string, href: string): string {
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    // keep raw
  }
  const cleanHref = decoded.split('#')[0];
  const full = baseDir ? `${baseDir}/${cleanHref}` : cleanHref.replace(/^\/+/, '');
  const stack: string[] = [];
  for (const p of full.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') {
      if (stack.length) stack.pop();
    } else {
      stack.push(p);
    }
  }
  return stack.join('/');
}

export async function readEpubMeta(buffer: Buffer): Promise<EpubMetaResult> {
  let title = '';
  let author = '';
  let cover: Buffer | undefined;
  let coverExt = 'jpg';

  try {
    const zip = await JSZip.loadAsync(buffer);
    let opfPath: string | undefined;

    const container = zip.file('META-INF/container.xml');
    if (container) {
      try {
        const xml = await container.async('string');
        const parsed = parser.parse(xml);
        const rootfiles = toArray(parsed?.container?.rootfiles?.rootfile);
        const rf = rootfiles.find((r) => r && r['@_full-path']);
        if (rf) opfPath = rf['@_full-path'];
      } catch {
        // fallback below
      }
    }
    if (!opfPath) {
      opfPath = Object.keys(zip.files).find((k) => k.toLowerCase().endsWith('.opf'));
    }
    if (!opfPath) return { title, author, coverExt };

    const opfFile = zip.file(opfPath);
    if (!opfFile) return { title, author, coverExt };
    const baseDir = opfPath.includes('/') ? opfPath.substring(0, opfPath.lastIndexOf('/')) : '';

    const opfXml = await opfFile.async('string');
    const opf = parser.parse(opfXml);
    const pkg = opf?.package || Object.values(opf || {}).find((v: any) => v && v.metadata);

    if (pkg) {
      const metaObj = pkg.metadata || {};
      title = toText(metaObj.title);
      author = toText(metaObj.creator);

      const items = toArray(metaObj.manifest?.item);
      const manifest = new Map<string, string>();
      let coverId: string | undefined;
      let coverHref: string | undefined;

      for (const m of toArray(metaObj.metadata?.meta || metaObj.meta)) {
        if (m && typeof m['@_name'] === 'string' && m['@_name'].toLowerCase() === 'cover') {
          if (m['@_content']) coverId = String(m['@_content']);
        }
      }

      for (const item of items) {
        if (!item) continue;
        const id = item['@_id'] ? String(item['@_id']) : '';
        const href = item['@_href'] ? String(item['@_href']) : '';
        const props = item['@_properties'] ? String(item['@_properties']) : '';
        if (id && href) manifest.set(id, href);
        if (props.toLowerCase().includes('cover-image') && href) coverHref = href;
      }

      if (!coverHref && coverId && manifest.has(coverId)) coverHref = manifest.get(coverId)!;
      if (!coverHref) {
        for (const [, href] of manifest) {
          const h = href.toLowerCase();
          if (h.includes('cover') && (h.endsWith('.jpg') || h.endsWith('.jpeg') || h.endsWith('.png') || h.endsWith('.webp'))) {
            coverHref = href;
            break;
          }
        }
      }

      if (coverHref) {
        const normalized = normalizePath(baseDir, coverHref);
        const imgEntry =
          zip.file(normalized) ||
          zip.file(Object.keys(zip.files).find((k) => k === decodeSafe(normalized)) || '');
        if (imgEntry) {
          cover = await imgEntry.async('nodebuffer');
          if (normalized.toLowerCase().endsWith('.png')) coverExt = 'png';
          else if (normalized.toLowerCase().endsWith('.webp')) coverExt = 'webp';
          else if (normalized.toLowerCase().endsWith('.gif')) coverExt = 'gif';
        }
      }
    }
  } catch {
    // metadata parse failure is non-fatal
  }

  return { title, author, cover, coverExt };
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
