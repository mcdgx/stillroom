import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DEFAULT_STORE_PATH, ROOT_DIR, loadStore, saveStore } from './lib/store.mjs';
import { clipUrl, fetchInstagram, fetchSubstack, fetchXBatch } from './lib/fetchers.mjs';
import { applyLocalRules, applySmartFilter } from './lib/filter-engine.mjs';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

export function getLanUrl(port) {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === 'IPv4' || net.family === 4;
      if (!isV4 || net.internal) continue;
      const addr = net.address;
      if (addr.startsWith('169.254.')) continue; // Skip Windows APIPA link-local adapters
      const isPrivate =
        addr.startsWith('192.168.') ||
        addr.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(addr);
      let score = isPrivate ? 10 : 1;
      if (/wi-?fi|wlan/i.test(name)) score += 20;
      else if (/ethernet/i.test(name)) score += 10;
      if (/vethernet|virtual|wsl|docker|hyper-v|vmware|tailscale/i.test(name)) score -= 15;
      candidates.push({ addr, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length > 0) {
    return `http://${candidates[0].addr}:${port}`;
  }
  return `http://localhost:${port}`;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    totalBytes += chunk.length;
    if (totalBytes > 1024 * 1024) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function buildStatePayload(store, port) {
  const sortedItems = [...store.items].sort((a, b) => {
    const tA = new Date(a.publishedAt || 0).getTime();
    const tB = new Date(b.publishedAt || 0).getTime();
    return tB - tA;
  });

  return {
    sources: store.sources,
    items: sortedItems,
    rules: store.rules,
    meta: {
      ...store.meta,
      port,
      lanUrl: getLanUrl(port)
    }
  };
}

function normalizeSourceInput(platform, rawInput) {
  const input = String(rawInput || '').trim();
  if (!input) {
    throw new Error('Please enter a source handle, domain, or URL.');
  }

  if (platform === 'substack') {
    let domain = input.replace(/^https?:\/\//i, '').split('/')[0].trim();
    if (!domain.includes('.')) {
      domain = `${domain.replace(/^@/, '')}.substack.com`;
    }
    const cleanName = domain
      .replace(/^www\./, '')
      .replace(/\.substack\.com$/i, '')
      .replace(/\.[a-z]{2,}$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

    return {
      handleOrDomain: domain.toLowerCase(),
      name: cleanName || domain,
      url: `https://${domain}`
    };
  }

  if (platform === 'x' || platform === 'instagram') {
    let handle = input;
    if (/^https?:\/\//i.test(input)) {
      const u = new URL(input);
      handle = u.pathname.split('/').filter(Boolean)[0] || input;
    }
    handle = handle.replace(/^@+/, '').split(/[/?#]/)[0].trim();
    if (!handle) {
      throw new Error('Please enter a valid handle or profile URL.');
    }
    const url = platform === 'x'
      ? `https://x.com/${handle}`
      : `https://www.instagram.com/${handle}/`;

    return {
      handleOrDomain: `@${handle}`,
      name: handle,
      url
    };
  }

  throw new Error('Platform must be substack, x, or instagram.');
}

function mergeItemsPreservingState(existingItems, freshItems, syncedSourceIds) {
  const existingById = new Map();
  const existingByUrl = new Map();
  for (const item of existingItems) {
    existingById.set(item.id, item);
    if (item.url) existingByUrl.set(item.url, item);
  }

  const mergedFresh = freshItems.map((item) => {
    const prev = existingById.get(item.id) || existingByUrl.get(item.url);
    if (!prev) return item;
    return {
      ...item,
      saved: Boolean(prev.saved),
      read: Boolean(prev.read),
      overrideDecision: prev.overrideDecision ?? null
    };
  });

  const freshIds = new Set(mergedFresh.map((i) => i.id));
  const keptOld = existingItems.filter((item) => {
    if (freshIds.has(item.id)) return false;
    if (item.sourceId === 'clipped' || item.saved) return true;
    // Keep previously synced items if that source didn't return fresh items this round
    return !syncedSourceIds.has(item.sourceId);
  });

  return [...mergedFresh, ...keptOld];
}

async function refreshAllSources(store, { smart = true } = {}) {
  const activeSources = store.sources.filter((s) => s.active !== false);
  const substackSources = activeSources.filter((s) => s.platform === 'substack');
  const xSources = activeSources.filter((s) => s.platform === 'x');
  const igSources = activeSources.filter((s) => s.platform === 'instagram');

  const nowIso = new Date().toISOString();
  const freshItems = [];
  const syncedSourceIds = new Set();

  const [substackResults, xResult, igResults] = await Promise.all([
    Promise.all(substackSources.map(async (src) => ({ src, res: await fetchSubstack(src) }))),
    fetchXBatch(xSources),
    Promise.all(igSources.map(async (src) => ({ src, res: await fetchInstagram(src) })))
  ]);

  const statusBySourceId = new Map();

  for (const { src, res } of substackResults) {
    statusBySourceId.set(src.id, {
      status: res.status,
      statusNote: res.statusNote,
      lastFetchedAt: nowIso
    });
    if (res.items.length > 0) {
      syncedSourceIds.add(src.id);
      freshItems.push(...res.items);
    }
  }

  for (const [srcId, update] of xResult.sourceUpdates.entries()) {
    statusBySourceId.set(srcId, {
      status: update.status,
      statusNote: update.statusNote,
      lastFetchedAt: nowIso
    });
  }
  if (xResult.items.length > 0) {
    for (const item of xResult.items) {
      syncedSourceIds.add(item.sourceId);
    }
    freshItems.push(...xResult.items);
  }

  for (const { src, res } of igResults) {
    statusBySourceId.set(src.id, {
      status: res.status,
      statusNote: res.statusNote,
      lastFetchedAt: nowIso
    });
    if (res.items.length > 0) {
      syncedSourceIds.add(src.id);
      freshItems.push(...res.items);
    }
  }

  store.sources = store.sources.map((src) => {
    const upd = statusBySourceId.get(src.id);
    return upd ? { ...src, ...upd } : src;
  });

  const merged = mergeItemsPreservingState(store.items, freshItems, syncedSourceIds);
  let filtered = applyLocalRules(merged, store.rules);
  if (smart && store.rules.useSmartFilter) {
    filtered = await applySmartFilter(filtered, store.rules);
  }

  store.items = filtered;
  store.meta.lastSyncAt = nowIso;
  return store;
}

function serveStatic(reqPath, res) {
  if (reqPath === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(resolved).pipe(res);
}

export function createAppServer({ port = Number(process.env.PORT || 4310), storePath = DEFAULT_STORE_PATH } = {}) {
  let activePort = port;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      if (method === 'GET' && pathname === '/api/state') {
        const store = loadStore(storePath);
        return sendJson(res, 200, buildStatePayload(store, activePort));
      }

      if (method === 'POST' && pathname === '/api/refresh') {
        const body = await readJsonBody(req).catch(() => ({}));
        const store = loadStore(storePath);
        await refreshAllSources(store, { smart: body.smart !== false });
        saveStore(store, storePath);
        return sendJson(res, 200, buildStatePayload(store, activePort));
      }

      if (method === 'POST' && pathname === '/api/sources') {
        const body = await readJsonBody(req);
        const platform = String(body.platform || '').toLowerCase();
        const normalized = normalizeSourceInput(platform, body.input);
        const store = loadStore(storePath);

        const dup = store.sources.find(
          (s) => s.platform === platform && s.handleOrDomain.toLowerCase() === normalized.handleOrDomain.toLowerCase()
        );
        if (dup) {
          return sendJson(res, 409, { error: 'This source is already in your reading room.' });
        }

        const newSource = {
          id: `src_${platform}_${crypto.randomBytes(4).toString('hex')}`,
          platform,
          handleOrDomain: normalized.handleOrDomain,
          name: normalized.name,
          url: normalized.url,
          active: true,
          status: 'pending',
          statusNote: 'Added — ready to sync',
          lastFetchedAt: null
        };

        // Fetch immediately for Substack/IG so user sees instant feedback
        if (platform === 'substack') {
          const fetched = await fetchSubstack(newSource);
          newSource.status = fetched.status;
          newSource.statusNote = fetched.statusNote;
          newSource.lastFetchedAt = new Date().toISOString();
          if (fetched.items.length > 0) {
            const merged = mergeItemsPreservingState(store.items, fetched.items, new Set([newSource.id]));
            store.items = applyLocalRules(merged, store.rules);
          }
        } else if (platform === 'instagram') {
          const fetched = await fetchInstagram(newSource);
          newSource.status = fetched.status;
          newSource.statusNote = fetched.statusNote;
          newSource.lastFetchedAt = new Date().toISOString();
        } else if (platform === 'x') {
          const xRes = await fetchXBatch([newSource]);
          const upd = xRes.sourceUpdates.get(newSource.id);
          if (upd) {
            newSource.status = upd.status;
            newSource.statusNote = upd.statusNote;
            newSource.lastFetchedAt = new Date().toISOString();
          }
          if (xRes.items.length > 0) {
            const merged = mergeItemsPreservingState(store.items, xRes.items, new Set([newSource.id]));
            store.items = applyLocalRules(merged, store.rules);
          }
        }

        store.sources.push(newSource);
        saveStore(store, storePath);
        return sendJson(res, 201, { source: newSource, ...buildStatePayload(store, activePort) });
      }

      if (method === 'DELETE' && pathname.startsWith('/api/sources/')) {
        const sourceId = decodeURIComponent(pathname.slice('/api/sources/'.length));
        const store = loadStore(storePath);
        const before = store.sources.length;
        store.sources = store.sources.filter((s) => s.id !== sourceId);
        if (store.sources.length === before) {
          return sendJson(res, 404, { error: 'Source not found.' });
        }
        store.items = store.items.filter((item) => item.sourceId !== sourceId || item.saved);
        saveStore(store, storePath);
        return sendJson(res, 200, buildStatePayload(store, activePort));
      }

      if (method === 'POST' && pathname === '/api/clip') {
        const body = await readJsonBody(req);
        const item = await clipUrl(body.url);
        const store = loadStore(storePath);
        const filtered = store.items.filter((existing) => existing.url !== item.url && existing.id !== item.id);
        store.items = [item, ...filtered];
        saveStore(store, storePath);
        return sendJson(res, 201, { item, ...buildStatePayload(store, activePort) });
      }

      if (method === 'POST' && pathname === '/api/rules') {
        const body = await readJsonBody(req);
        const store = loadStore(storePath);
        const toList = (val) => {
          if (Array.isArray(val)) return val.map((s) => String(s).trim()).filter(Boolean);
          return String(val || '').split(',').map((s) => s.trim()).filter(Boolean);
        };

        store.rules = {
          prompt: typeof body.prompt === 'string' ? body.prompt.trim() : store.rules.prompt,
          keepTopics: body.keepTopics !== undefined ? toList(body.keepTopics) : store.rules.keepTopics,
          muteTopics: body.muteTopics !== undefined ? toList(body.muteTopics) : store.rules.muteTopics,
          hidePromos: body.hidePromos !== undefined ? Boolean(body.hidePromos) : store.rules.hidePromos,
          useSmartFilter: body.useSmartFilter !== undefined ? Boolean(body.useSmartFilter) : store.rules.useSmartFilter
        };

        store.items = applyLocalRules(store.items, store.rules);
        if (body.reapplySmart) {
          store.items = await applySmartFilter(store.items, store.rules);
        }
        saveStore(store, storePath);
        return sendJson(res, 200, buildStatePayload(store, activePort));
      }

      if (method === 'PATCH' && pathname.startsWith('/api/items/')) {
        const itemId = decodeURIComponent(pathname.slice('/api/items/'.length));
        const body = await readJsonBody(req);
        const store = loadStore(storePath);
        const idx = store.items.findIndex((i) => i.id === itemId);
        if (idx === -1) {
          return sendJson(res, 404, { error: 'Item not found.' });
        }

        const current = store.items[idx];
        const updated = {
          ...current,
          ...(typeof body.saved === 'boolean' ? { saved: body.saved } : {}),
          ...(typeof body.read === 'boolean' ? { read: body.read } : {}),
          ...(body.overrideDecision !== undefined ? { overrideDecision: body.overrideDecision } : {})
        };
        store.items[idx] = updated;

        if (body.overrideDecision !== undefined) {
          store.items = applyLocalRules(store.items, store.rules);
        }
        saveStore(store, storePath);
        const finalItem = store.items.find((i) => i.id === itemId) || updated;
        return sendJson(res, 200, { item: finalItem, ...buildStatePayload(store, activePort) });
      }

      if (method === 'GET' && !pathname.startsWith('/api/')) {
        return serveStatic(pathname, res);
      }

      return sendJson(res, 404, { error: 'Route not found.' });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || 'Request failed.' });
    }
  });

  server.setPort = (p) => {
    activePort = p;
  };

  return server;
}

export function startServer(port = Number(process.env.PORT || 4310), storePath = DEFAULT_STORE_PATH) {
  const server = createAppServer({ port, storePath });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      server.setPort(boundPort);
      resolve({ server, port: boundPort, lanUrl: getLanUrl(boundPort) });
    });
  });
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  startServer().then(({ port, lanUrl }) => {
    console.log(`Stillroom listening on http://localhost:${port}`);
    console.log(`Phone access (same Wi-Fi): ${lanUrl}`);
  }).catch((err) => {
    console.error('Failed to start Stillroom:', err);
    process.exit(1);
  });
}
