import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import crypto from 'node:crypto';

const execFileAsync = promisify(execFile);

const GROK_CANDIDATES = [
  'C:\\Users\\user\\.grok\\bin\\grok.exe',
  'grok'
];

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'blockquote',
  'ul', 'ol', 'li', 'a', 'strong', 'em',
  'code', 'pre', 'img', 'figure', 'figcaption', 'hr'
]);

const VOID_TAGS = new Set(['img', 'hr']);

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™'
};

export function decodeEntities(str = '') {
  return String(str).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity] ?? full;
  });
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function stripTags(html = '') {
  return decodeEntities(String(html).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function makeExcerpt(text = '', maxLen = 240) {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 100 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

export function estimateReadMinutes(text = '') {
  const words = String(text).trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 220));
}

function isSafeUrl(raw = '') {
  const trimmed = String(raw).trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase().replace(/[\u0000-\u0020]+/g, '');
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return false;
  }
  return /^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed) || trimmed.startsWith('/');
}

function removeBlockContainers(html) {
  let out = html;
  // Strip dangerous or interactive blocks including their inner content
  const blockedTags = ['script', 'style', 'iframe', 'noscript', 'form', 'button', 'input', 'select', 'textarea', 'svg'];
  for (const tag of blockedTags) {
    const pairRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    const selfRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi');
    out = out.replace(pairRe, '').replace(selfRe, '');
  }
  // Strip HTML comments
  out = out.replace(/<!--[\s\S]*?-->/g, '');

  // Strip Substack subscribe/share widget blocks
  const widgetClassRe = /\b(subscription-widget(?:-wrap)?|subscribe-widget|captioned-button-wrap|button-wrapper|share-dialog|post-ufi|pencraft|footer-wrap)\b/i;
  out = out.replace(/<(div|section|aside)\b([^>]*)>([\s\S]*?)<\/\1>/gi, (full, _tag, attrs) => {
    if (widgetClassRe.test(attrs)) return '';
    return full;
  });
  return out;
}

function isTrackingPixel(attrs = '') {
  const widthMatch = attrs.match(/\bwidth\s*=\s*["']?\s*(\d+)/i);
  const heightMatch = attrs.match(/\bheight\s*=\s*["']?\s*(\d+)/i);
  if (widthMatch && Number(widthMatch[1]) <= 2) return true;
  if (heightMatch && Number(heightMatch[1]) <= 2) return true;
  if (/width\s*:\s*[012]px|height\s*:\s*[012]px/i.test(attrs)) return true;
  const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const src = srcMatch ? (srcMatch[1] || srcMatch[2] || srcMatch[3] || '') : '';
  if (/substack\.com\/img\/email|\/open\?token=|eotrx\.substackcdn\.com|pixel|beacon/i.test(src)) {
    return true;
  }
  return false;
}

function getAttr(attrs, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = attrs.match(re);
  if (!match) return '';
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
}

export function sanitizeHtml(rawHtml = '') {
  if (!rawHtml) return '';
  let cleaned = removeBlockContainers(String(rawHtml));

  // Normalize common formatting aliases before tag filtering
  cleaned = cleaned
    .replace(/<(\/?)b(\b[^>]*)>/gi, '<$1strong>')
    .replace(/<(\/?)i(\b[^>]*)>/gi, '<$1em>')
    .replace(/<(\/?)h[56](\b[^>]*)>/gi, '<$1h4>');

  // Strip or sanitize every HTML tag
  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, rawTag, attrs = '') => {
    const isClosing = full.startsWith('</');
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      return '';
    }
    if (isClosing) {
      return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
    }
    if (tag === 'hr') return '<hr>';
    if (tag === 'a') {
      const href = getAttr(attrs, 'href');
      if (!isSafeUrl(href)) return '<a>';
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">`;
    }
    if (tag === 'img') {
      if (isTrackingPixel(attrs)) return '';
      const src = getAttr(attrs, 'src');
      if (!isSafeUrl(src) || src.startsWith('mailto:')) return '';
      const alt = getAttr(attrs, 'alt');
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">`;
    }
    return `<${tag}>`;
  });

  // Remove empty paragraphs and excessive spacing
  cleaned = cleaned
    .replace(/<p>\s*(?:&nbsp;|\s)*<\/p>/gi, '')
    .replace(/<a>([\s\S]*?)<\/a>/gi, '$1')
    .trim();

  return cleaned;
}

export function textToParagraphsHtml(text = '') {
  const blocks = String(text)
    .trim()
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return '';
  return blocks
    .map((block) => {
      const withBreaks = escapeHtml(block).replace(/\n/g, '<br>');
      return `<p>${withBreaks}</p>`;
    })
    .join('\n');
}

function stableId(prefix, seed) {
  const hash = crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 12);
  return `${prefix}_${hash}`;
}

function unwrapCdata(str = '') {
  return String(str).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

function extractTagValue(xml, tagNames) {
  for (const tag of tagNames) {
    const escapedTag = tag.replace(':', '\\:');
    const re = new RegExp(`<${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/${escapedTag}>`, 'i');
    const match = xml.match(re);
    if (match) {
      return unwrapCdata(match[1]);
    }
  }
  return '';
}

function extractLink(entryXml) {
  // Atom <link rel="alternate" href="..."/> or <link href="..."/>
  const attrMatch = entryXml.match(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i);
  if (attrMatch) return decodeEntities(attrMatch[1].trim());
  const bodyMatch = entryXml.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i);
  if (bodyMatch) return decodeEntities(unwrapCdata(bodyMatch[1]).trim());
  return '';
}

function toIsoDate(raw) {
  if (!raw) return new Date().toISOString();
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function normalizeSubstackFeedUrls(input = '') {
  let clean = String(input).trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  clean = clean.replace(/\/feed$/i, '');
  if (!clean) return [];
  if (!clean.includes('.')) {
    return [`https://${clean.replace(/^@/, '')}.substack.com/feed`];
  }
  return [`https://${clean}/feed`];
}

export function parseFeedXml(xmlText, source) {
  const isAtom = /<entry\b/i.test(xmlText) && !/<item\b/i.test(xmlText);
  const blockRe = isAtom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi;
  const blocks = xmlText.match(blockRe) || [];
  const items = [];

  for (const block of blocks.slice(0, 6)) {
    const rawTitle = extractTagValue(block, ['title']);
    const title = decodeEntities(stripTags(rawTitle)) || 'Untitled piece';
    const url = extractLink(block) || source.url;
    const rawBody = extractTagValue(block, ['content:encoded', 'content', 'description', 'summary']);
    const contentHtml = sanitizeHtml(decodeEntities(rawBody)) || textToParagraphsHtml(stripTags(rawBody));
    const plainText = stripTags(contentHtml || rawBody);
    const excerpt = makeExcerpt(plainText, 240);
    const rawDate = extractTagValue(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const publishedAt = toIsoDate(rawDate);
    const rawAuthor = extractTagValue(block, ['dc:creator', 'author'])
      .replace(/<name>([\s\S]*?)<\/name>/i, '$1');
    const author = decodeEntities(stripTags(rawAuthor)) || source.name;
    const guid = extractTagValue(block, ['guid', 'id']) || url || `${source.id}:${title}`;

    items.push({
      id: stableId('sub', `${source.id}:${guid}`),
      sourceId: source.id,
      platform: 'substack',
      author,
      handleOrDomain: source.handleOrDomain,
      title,
      excerpt,
      contentHtml: contentHtml || `<p>${escapeHtml(excerpt)}</p>`,
      url,
      publishedAt,
      readMinutes: estimateReadMinutes(plainText),
      decision: 'keep',
      filterReason: 'Included in your edition',
      priorityScore: 0,
      overrideDecision: null,
      saved: false,
      read: false,
      fetchedAt: new Date().toISOString()
    });
  }

  return items;
}

export async function fetchSubstack(source) {
  const feedUrls = normalizeSubstackFeedUrls(source.handleOrDomain || source.url);
  let lastError = 'Could not reach feed';

  for (const feedUrl of feedUrls) {
    try {
      const res = await fetch(feedUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9'
        },
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) {
        lastError = `Feed returned HTTP ${res.status}`;
        continue;
      }
      const xml = await res.text();
      const items = parseFeedXml(xml, source);
      if (items.length === 0) {
        lastError = 'Feed had no readable entries';
        continue;
      }
      return {
        items,
        status: 'ok',
        statusNote: `${items.length} recent pieces`
      };
    } catch (err) {
      lastError = err?.name === 'TimeoutError' ? 'Timed out after 15s' : (err?.message || 'Fetch error');
    }
  }

  return {
    items: [],
    status: 'limited',
    statusNote: lastError
  };
}

export function extractBalancedJson(text = '', openChar = '[') {
  const closeChar = openChar === '{' ? '}' : ']';
  const start = text.indexOf(openChar);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

export async function runGrokPrompt(prompt, timeoutMs = 25000) {
  const bin = GROK_CANDIDATES.find((candidate) => candidate === 'grok' || fs.existsSync(candidate)) || 'grok';
  const { stdout } = await execFileAsync(
    bin,
    ['-m', 'grok-4.7-build-fast', '-p', '--no-memory', '--permission-mode', 'bypassPermissions', prompt],
    {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true
    }
  );
  return String(stdout || '').trim();
}

function summarizePostTitle(text = '', fallbackAuthor = '') {
  const firstLine = String(text).split(/\r?\n/)[0].trim();
  const sentence = firstLine.split(/(?<=[.!?])\s+/)[0].trim() || firstLine;
  if (!sentence) return fallbackAuthor ? `Note from ${fallbackAuthor}` : 'X post';
  if (sentence.length <= 84) return sentence;
  const sliced = sentence.slice(0, 81);
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 40 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

export async function fetchXBatch(xSources) {
  const active = (xSources || []).filter((s) => s.active !== false);
  if (active.length === 0) {
    return { items: [], sourceUpdates: new Map() };
  }

  const handles = active.map((s) => s.handleOrDomain.replace(/^@/, '').trim()).filter(Boolean);
  const prompt = [
    `Fetch the 3 most recent original X (Twitter) posts (no replies, no retweets) for each of these handles: ${handles.map((h) => '@' + h).join(', ')}.`,
    'Return ONLY a raw JSON array (no markdown fences, no commentary) where each object has exact keys:',
    'id (string), handle (string without @), author (string display name), published_at (ISO 8601 string), text (full post text), url (canonical https://x.com/... status URL).',
    'Never invent posts; if an account has no recent posts accessible, omit it.'
  ].join(' ');

  const sourceUpdates = new Map();
  let parsed = [];

  try {
    const rawOut = await runGrokPrompt(prompt, 25000);
    const jsonSlice = extractBalancedJson(rawOut, '[');
    if (jsonSlice) {
      const data = JSON.parse(jsonSlice);
      if (Array.isArray(data)) parsed = data;
    }
  } catch (err) {
    const msg = err?.killed || err?.code === 'ETIMEDOUT' ? 'Timed out after 25s' : 'X lookup unavailable right now';
    for (const src of active) {
      sourceUpdates.set(src.id, { status: 'limited', statusNote: msg });
    }
    return { items: [], sourceUpdates };
  }

  const byHandle = new Map();
  for (const src of active) {
    byHandle.set(src.handleOrDomain.replace(/^@/, '').toLowerCase(), src);
  }

  const items = [];
  const counts = new Map();

  for (const post of parsed) {
    if (!post || typeof post !== 'object' || !post.text) continue;
    const normHandle = String(post.handle || '').replace(/^@/, '').toLowerCase();
    const src = byHandle.get(normHandle);
    if (!src) continue;

    const currentCount = counts.get(src.id) || 0;
    if (currentCount >= 3) continue;
    counts.set(src.id, currentCount + 1);

    const cleanText = String(post.text).trim();
    const postUrl = isSafeUrl(post.url) ? post.url : src.url;
    const author = String(post.author || src.name || `@${normHandle}`).trim();

    items.push({
      id: stableId('x', `${src.id}:${post.id || postUrl || cleanText.slice(0, 60)}`),
      sourceId: src.id,
      platform: 'x',
      author,
      handleOrDomain: src.handleOrDomain,
      title: summarizePostTitle(cleanText, author),
      excerpt: makeExcerpt(cleanText, 240),
      contentHtml: textToParagraphsHtml(cleanText),
      url: postUrl,
      publishedAt: toIsoDate(post.published_at),
      readMinutes: estimateReadMinutes(cleanText),
      decision: 'keep',
      filterReason: 'Included in your edition',
      priorityScore: 0,
      overrideDecision: null,
      saved: false,
      read: false,
      fetchedAt: new Date().toISOString()
    });
  }

  for (const src of active) {
    const count = counts.get(src.id) || 0;
    if (count > 0) {
      sourceUpdates.set(src.id, { status: 'ok', statusNote: `${count} recent posts` });
    } else {
      sourceUpdates.set(src.id, { status: 'limited', statusNote: 'No recent original posts returned' });
    }
  }

  return { items, sourceUpdates };
}

export async function fetchInstagram(source) {
  const handle = String(source.handleOrDomain || '').replace(/^@/, '').trim();
  const profileUrl = `https://www.instagram.com/${encodeURIComponent(handle)}/`;
  const blockedNote = 'Instagram blocks automatic feed lookup — paste any post link to read it here';

  try {
    const res = await fetch(profileUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      return { items: [], status: 'limited', statusNote: blockedNote };
    }
    const html = await res.text();
    const isLoginWall = /login|accounts\/login/i.test(res.url) || !/edge_owner_to_timeline_media/i.test(html);
    if (isLoginWall) {
      return { items: [], status: 'limited', statusNote: blockedNote };
    }
    return { items: [], status: 'limited', statusNote: blockedNote };
  } catch {
    return { items: [], status: 'limited', statusNote: blockedNote };
  }
}

export function detectPlatformFromUrl(rawUrl) {
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase();
  if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
    return 'x';
  }
  if (host.includes('instagram.com')) {
    return 'instagram';
  }
  if (host.includes('substack.com')) {
    return 'substack';
  }
  return 'web';
}

function extractMeta(html, names) {
  for (const name of names) {
    const re = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${name}["'][^>]*content\\s*=\\s*["']([^"']*)["'][^>]*>`, 'i');
    const match = html.match(re);
    if (match?.[1]) return decodeEntities(match[1].trim());
    const revRe = new RegExp(`<meta\\b[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*(?:property|name)\\s*=\\s*["']${name}["'][^>]*>`, 'i');
    const revMatch = html.match(revRe);
    if (revMatch?.[1]) return decodeEntities(revMatch[1].trim());
  }
  return '';
}

export async function clipUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    throw new Error('Please enter a valid http or https link.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https links are supported.');
  }

  const normalizedUrl = parsed.toString();
  const platform = detectPlatformFromUrl(normalizedUrl);

  if (platform === 'x') {
    const prompt = [
      `Read this X post URL: ${normalizedUrl}.`,
      'Return ONLY a single raw JSON object (no markdown fences, no commentary) with keys:',
      'id (string), handle (string), author (string), published_at (ISO 8601 string), title (short 8-12 word headline), text (full post text), url (string).'
    ].join(' ');
    try {
      const rawOut = await runGrokPrompt(prompt, 20000);
      const jsonSlice = extractBalancedJson(rawOut, '{');
      if (jsonSlice) {
        const post = JSON.parse(jsonSlice);
        if (post?.text) {
          const text = String(post.text).trim();
          const author = String(post.author || post.handle || 'X post').trim();
          const handle = post.handle ? `@${String(post.handle).replace(/^@/, '')}` : parsed.pathname.split('/')[1] || 'x.com';
          return {
            id: stableId('clip', normalizedUrl),
            sourceId: 'clipped',
            platform: 'x',
            author,
            handleOrDomain: handle,
            title: String(post.title || summarizePostTitle(text, author)).trim(),
            excerpt: makeExcerpt(text, 240),
            contentHtml: textToParagraphsHtml(text),
            url: normalizedUrl,
            publishedAt: toIsoDate(post.published_at),
            readMinutes: estimateReadMinutes(text),
            decision: 'keep',
            filterReason: 'Saved by you',
            priorityScore: 100,
            overrideDecision: 'keep',
            saved: true,
            read: false,
            fetchedAt: new Date().toISOString()
          };
        }
      }
    } catch {
      // Fall through to honest fallback card with Original link
    }
    return {
      id: stableId('clip', normalizedUrl),
      sourceId: 'clipped',
      platform: 'x',
      author: parsed.pathname.split('/')[1] ? `@${parsed.pathname.split('/')[1]}` : 'X post',
      handleOrDomain: 'x.com',
      title: 'Clipped X post',
      excerpt: 'Saved to your reading room. Open Original to view the post directly on X.',
      contentHtml: '<p>Saved to your reading room. Use the Original link above if X limited automated preview.</p>',
      url: normalizedUrl,
      publishedAt: new Date().toISOString(),
      readMinutes: 1,
      decision: 'keep',
      filterReason: 'Saved by you',
      priorityScore: 100,
      overrideDecision: 'keep',
      saved: true,
      read: false,
      fetchedAt: new Date().toISOString()
    };
  }

  let html = '';
  try {
    const res = await fetch(normalizedUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(12000)
    });
    if (res.ok) {
      html = await res.text();
    }
  } catch {
    html = '';
  }

  const ogTitle = extractMeta(html, ['og:title', 'twitter:title']);
  const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = decodeEntities(ogTitle || (titleTagMatch ? stripTags(titleTagMatch[1]) : '')).trim()
    || (platform === 'instagram' ? 'Clipped Instagram post' : parsed.hostname);

  const ogDesc = extractMeta(html, ['og:description', 'description', 'twitter:description']);
  const siteName = extractMeta(html, ['og:site_name', 'author']) || parsed.hostname.replace(/^www\./, '');

  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  let bodyHtml = '';
  if (articleMatch?.[1]) {
    bodyHtml = sanitizeHtml(articleMatch[1]);
  } else if (html) {
    const paragraphs = (html.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || []).slice(0, 20).join('\n');
    bodyHtml = sanitizeHtml(paragraphs);
  }

  if (!bodyHtml || stripTags(bodyHtml).length < 40) {
    const fallbackText = ogDesc
      || (platform === 'instagram'
        ? 'Instagram exposed limited preview metadata for this link. Open Original to view the full post.'
        : 'Saved link to your reading room. Open Original to view the full page.');
    bodyHtml = textToParagraphsHtml(fallbackText);
  }

  const plainText = stripTags(bodyHtml);
  const mappedPlatform = platform === 'web' ? 'substack' : platform;

  return {
    id: stableId('clip', normalizedUrl),
    sourceId: 'clipped',
    platform: mappedPlatform,
    author: siteName,
    handleOrDomain: parsed.hostname.replace(/^www\./, ''),
    title,
    excerpt: makeExcerpt(ogDesc || plainText, 240),
    contentHtml: bodyHtml,
    url: normalizedUrl,
    publishedAt: new Date().toISOString(),
    readMinutes: estimateReadMinutes(plainText),
    decision: 'keep',
    filterReason: 'Saved by you',
    priorityScore: 100,
    overrideDecision: 'keep',
    saved: true,
    read: false,
    fetchedAt: new Date().toISOString()
  };
}
