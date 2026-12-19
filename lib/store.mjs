import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DEFAULT_STORE_PATH = path.join(ROOT_DIR, 'data', 'store.json');

export function createDefaultStore() {
  return {
    sources: [
      {
        id: 'src_substack_acx',
        platform: 'substack',
        handleOrDomain: 'astralcodexten.substack.com',
        name: 'Astral Codex Ten',
        url: 'https://astralcodexten.substack.com',
        active: true,
        status: 'pending',
        statusNote: 'Waiting for first sync',
        lastFetchedAt: null
      },
      {
        id: 'src_substack_out',
        platform: 'substack',
        handleOrDomain: 'www.oneusefulthing.org',
        name: 'One Useful Thing',
        url: 'https://www.oneusefulthing.org',
        active: true,
        status: 'pending',
        statusNote: 'Waiting for first sync',
        lastFetchedAt: null
      },
      {
        id: 'src_substack_eh',
        platform: 'substack',
        handleOrDomain: 'www.experimental-history.com',
        name: 'Experimental History',
        url: 'https://www.experimental-history.com',
        active: true,
        status: 'pending',
        statusNote: 'Waiting for first sync',
        lastFetchedAt: null
      },
      {
        id: 'src_x_karpathy',
        platform: 'x',
        handleOrDomain: '@karpathy',
        name: 'Andrej Karpathy',
        url: 'https://x.com/karpathy',
        active: true,
        status: 'pending',
        statusNote: 'Waiting for first sync',
        lastFetchedAt: null
      },
      {
        id: 'src_x_paulg',
        platform: 'x',
        handleOrDomain: '@paulg',
        name: 'Paul Graham',
        url: 'https://x.com/paulg',
        active: true,
        status: 'pending',
        statusNote: 'Waiting for first sync',
        lastFetchedAt: null
      },
      {
        id: 'src_ig_designboom',
        platform: 'instagram',
        handleOrDomain: '@designboom',
        name: 'Designboom',
        url: 'https://www.instagram.com/designboom/',
        active: true,
        status: 'pending',
        statusNote: 'Waiting for first sync',
        lastFetchedAt: null
      }
    ],
    items: [],
    rules: {
      prompt: 'Keep thoughtful essays, craft, design, science, and engineering. Hide politics, outrage, culture-war drama, giveaways, and promos.',
      keepTopics: ['design', 'engineering', 'ai', 'science', 'essay', 'craft'],
      muteTopics: ['giveaway', 'discount', 'promo', 'sponsored', 'breaking', 'election', 'politics'],
      hidePromos: true,
      useSmartFilter: true
    },
    meta: {
      lastSyncAt: null
    }
  };
}

function normalizeStore(raw) {
  const defaults = createDefaultStore();
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    sources: Array.isArray(raw.sources) ? raw.sources : defaults.sources,
    items: Array.isArray(raw.items) ? raw.items : [],
    rules: {
      ...defaults.rules,
      ...(raw.rules && typeof raw.rules === 'object' ? raw.rules : {}),
      keepTopics: Array.isArray(raw.rules?.keepTopics) ? raw.rules.keepTopics : defaults.rules.keepTopics,
      muteTopics: Array.isArray(raw.rules?.muteTopics) ? raw.rules.muteTopics : defaults.rules.muteTopics
    },
    meta: {
      ...defaults.meta,
      ...(raw.meta && typeof raw.meta === 'object' ? raw.meta : {})
    }
  };
}

export function loadStore(storePath = DEFAULT_STORE_PATH) {
  try {
    if (!fs.existsSync(storePath)) {
      const seeded = createDefaultStore();
      saveStore(seeded, storePath);
      return seeded;
    }
    const text = fs.readFileSync(storePath, 'utf8');
    return normalizeStore(JSON.parse(text));
  } catch {
    const seeded = createDefaultStore();
    saveStore(seeded, storePath);
    return seeded;
  }
}

export function saveStore(store, storePath = DEFAULT_STORE_PATH) {
  const dir = path.dirname(storePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpPath, storePath);
  return store;
}
