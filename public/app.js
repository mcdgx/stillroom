const STATIC_STORAGE_KEY = 'stillroom_static_v1';

const state = {
  mode: 'server',
  sources: [],
  items: [],
  rules: {
    prompt: '',
    keepTopics: [],
    muteTopics: [],
    hidePromos: true,
    useSmartFilter: true
  },
  meta: {
    lastSyncAt: null,
    lanUrl: 'http://localhost:4310',
    port: 4310
  },
  view: 'today',
  platform: 'all',
  addPlatform: 'substack',
  search: '',
  selectedId: null,
  isRefreshing: false
};

const PLATFORM_LABELS = {
  substack: 'Substack',
  x: 'X',
  instagram: 'Instagram'
};

const SOURCE_HINTS = {
  substack: {
    placeholder: 'e.g. astralcodexten.substack.com or oneusefulthing.org',
    hint: 'Paste a Substack link, custom newsletter domain, or publication name.'
  },
  x: {
    placeholder: 'e.g. @karpathy or https://x.com/paulg',
    hint: 'Enter an X handle or profile link. Original posts are fetched without replies or metrics.'
  },
  instagram: {
    placeholder: 'e.g. @designboom',
    hint: 'Instagram blocks automatic feed lookup, so you can track accounts here and drop post links below.'
  }
};

const $ = (id) => document.getElementById(id);

function esc(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isDesktop() {
  return window.innerWidth > 1080;
}

function formatEditionDate() {
  const now = new Date();
  const weekday = now.toLocaleDateString('en-US', { weekday: 'long' });
  const monthDay = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return `${weekday} edition · ${monthDay}`;
}

function formatRelativeTime(iso) {
  if (!iso) return 'Recent';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Recent';
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatSyncTime(iso) {
  if (!iso) return 'Not synced yet';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Synced recently';
  return `Synced ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

let toastTimer = null;
function showToast(message) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', next === 'dark' ? '#161513' : '#f7f4ee');
  }
  try {
    localStorage.setItem('stillroom_theme', next);
  } catch {
    // Ignore storage restriction
  }
}

function initTheme() {
  let saved = 'light';
  try {
    saved = localStorage.getItem('stillroom_theme') || 'light';
  } catch {
    saved = 'light';
  }
  applyTheme(saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function getItemsForView(viewName = state.view) {
  let list = state.items;
  if (viewName === 'today') {
    list = list.filter((i) => i.decision !== 'quiet');
  } else if (viewName === 'saved') {
    list = list.filter((i) => i.saved);
  } else if (viewName === 'quieted') {
    list = list.filter((i) => i.decision === 'quiet');
  }

  if (state.platform !== 'all') {
    list = list.filter((i) => i.platform === state.platform);
  }

  const q = state.search.trim().toLowerCase();
  if (q) {
    list = list.filter((i) =>
      `${i.title} ${i.author} ${i.excerpt} ${i.handleOrDomain}`.toLowerCase().includes(q)
    );
  }

  if (viewName === 'today') {
    return [...list].sort((a, b) => {
      if ((b.priorityScore || 0) !== (a.priorityScore || 0)) {
        return (b.priorityScore || 0) - (a.priorityScore || 0);
      }
      return new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime();
    });
  }

  return [...list].sort(
    (a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime()
  );
}

function syncCountsAndSidebar() {
  const todayItems = state.items.filter((i) => i.decision !== 'quiet');
  const savedItems = state.items.filter((i) => i.saved);
  const quietedItems = state.items.filter((i) => i.decision === 'quiet');
  const rulesCount = (state.rules.keepTopics?.length || 0) + (state.rules.muteTopics?.length || 0);

  $('countToday').textContent = String(todayItems.length);
  $('countSaved').textContent = String(savedItems.length);
  $('countQuieted').textContent = String(quietedItems.length);
  $('countSources').textContent = String(state.sources.length);
  $('countRules').textContent = String(rulesCount);

  $('lastSyncText').textContent = formatSyncTime(state.meta?.lastSyncAt);
  const shareUrl = state.mode === 'static'
    ? `${window.location.origin}${window.location.pathname}`
    : (state.meta?.lanUrl || 'http://localhost:4310');
  $('lanUrlText').textContent = shareUrl;
  if (state.mode === 'static' && window.location.protocol === 'https:') {
    const phoneHint = document.querySelector('#phoneAccessCard .field-hint');
    if (phoneHint) {
      phoneHint.textContent = 'Open this link on your phone browser and save it to your home screen.';
    }
  }

  const statusList = $('sidebarStatusList');
  if (statusList) {
    statusList.innerHTML = state.sources.map((src) => {
      const dotClass = src.status === 'ok' ? 'is-ok' : src.status === 'limited' ? 'is-limited' : '';
      const shortPlatform = src.platform === 'instagram' ? 'IG' : src.platform === 'x' ? 'X' : 'Sub';
      return `
        <div class="status-row" title="${esc(src.statusNote || '')}">
          <span class="status-dot ${dotClass}"></span>
          <span class="status-name">${esc(src.name || src.handleOrDomain)}</span>
          <span class="status-platform">${shortPlatform}</span>
        </div>
      `;
    }).join('');
  }
}

function renderFeed() {
  const visible = getItemsForView(state.view);
  const todayCount = state.items.filter((i) => i.decision !== 'quiet').length;
  const quietedCount = state.items.filter((i) => i.decision === 'quiet').length;
  const totalMinutes = visible.reduce((acc, item) => acc + (Number(item.readMinutes) || 1), 0);

  $('editionDate').textContent = formatEditionDate();

  if (state.view === 'today') {
    $('viewTitle').textContent = "Today's edition";
    $('editionSummary').textContent = `${todayCount} pieces ready · ${quietedCount} quieted · ~${totalMinutes} min reading`;
  } else if (state.view === 'saved') {
    $('viewTitle').textContent = 'Saved';
    $('editionSummary').textContent = `${visible.length} saved pieces · ~${totalMinutes} min reading`;
  } else if (state.view === 'quieted') {
    $('viewTitle').textContent = 'Quieted';
    $('editionSummary').textContent = `${quietedCount} pieces held back by your rules`;
  }

  const banner = $('statusBanner');
  if (state.platform === 'instagram') {
    const igSources = state.sources.filter((s) => s.platform === 'instagram' && s.status === 'limited');
    if (igSources.length > 0 && visible.length === 0) {
      banner.textContent = 'Instagram blocks automatic feed lookup. Drop any Instagram post link in Sources to read it quietly here.';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  } else {
    banner.hidden = true;
  }

  // Auto-select first item on desktop when none is selected or selection left the list
  if (isDesktop() && visible.length > 0 && !visible.some((i) => i.id === state.selectedId)) {
    state.selectedId = visible[0].id;
  }

  const feedList = $('feedList');
  if (visible.length === 0) {
    const emptyTitle = state.items.length === 0
      ? 'Your reading room is ready'
      : state.view === 'saved'
        ? 'Nothing saved yet'
        : state.view === 'quieted'
          ? 'Nothing quieted'
          : 'No matching pieces';
    const emptySub = state.items.length === 0
      ? 'Click Refresh to pull the latest essays from your Substack and X sources.'
      : state.view === 'saved'
        ? 'Bookmark any piece to keep it in this quiet shelf.'
        : 'Try switching platforms or clearing your search.';
    feedList.innerHTML = `
      <div class="empty-block">
        <div class="empty-title">${esc(emptyTitle)}</div>
        <div class="empty-sub">${esc(emptySub)}</div>
      </div>
    `;
    $('editionColophon').hidden = true;
  } else {
    feedList.innerHTML = visible.map((item) => {
      const isSelected = item.id === state.selectedId;
      const isSaved = Boolean(item.saved);
      const isRead = Boolean(item.read);
      const isQuieted = item.decision === 'quiet';
      const classes = [
        'feed-card',
        isSelected ? 'is-selected' : '',
        isSaved ? 'is-saved' : '',
        isRead ? 'is-read' : ''
      ].filter(Boolean).join(' ');

      const timePart = `${formatRelativeTime(item.publishedAt)} · ${item.readMinutes || 1} min`;
      const actionButtons = isQuieted
        ? `<button class="card-mini-btn" type="button" data-action="restore" data-id="${esc(item.id)}">Restore</button>`
        : `
          <button class="card-mini-btn ${isSaved ? 'is-saved' : ''}" type="button" data-action="save" data-id="${esc(item.id)}">${isSaved ? 'Saved' : 'Save'}</button>
          <button class="card-mini-btn" type="button" data-action="quiet" data-id="${esc(item.id)}">Quiet</button>
        `;

      return `
        <article class="${classes}" data-id="${esc(item.id)}" tabindex="0" role="button" aria-pressed="${isSelected ? 'true' : 'false'}">
          <div class="card-meta-row">
            <span class="card-source-line">
              <span class="platform-dot ${esc(item.platform)}"></span>
              <span class="card-author">${esc(item.author || item.handleOrDomain)}</span>
            </span>
            <span class="card-time">${esc(timePart)}</span>
          </div>
          <h2 class="card-title">${esc(item.title)}</h2>
          <p class="card-excerpt">${esc(item.excerpt)}</p>
          <div class="card-footer-row">
            <span class="card-filter-reason">${esc(item.filterReason || '')}</span>
            <div class="card-actions">${actionButtons}</div>
          </div>
        </article>
      `;
    }).join('');

    if (state.view === 'today') {
      $('editionColophon').hidden = false;
      $('colophonSub').textContent = quietedCount > 0
        ? `${quietedCount} noisier posts were held back in Quieted.`
        : 'Nothing else passed your rules today.';
    } else {
      $('editionColophon').hidden = true;
    }
  }

  renderReader();
}

function renderReader() {
  const item = state.items.find((i) => i.id === state.selectedId);
  const emptyEl = $('readerEmpty');
  const articleEl = $('readerArticle');

  if (!item) {
    emptyEl.hidden = false;
    emptyEl.style.display = 'flex';
    articleEl.hidden = true;
    articleEl.style.display = 'none';
    return;
  }

  emptyEl.hidden = true;
  emptyEl.style.display = 'none';
  articleEl.hidden = false;
  articleEl.style.display = 'flex';

  const platformLabel = PLATFORM_LABELS[item.platform] || item.platform;
  $('readerMetaSource').textContent = `${platformLabel} · ${item.handleOrDomain || item.author}`;
  $('readerByline').textContent = `${item.author} · ${formatRelativeTime(item.publishedAt)} · ${item.readMinutes || 1} min read`;
  $('readerTitle').textContent = item.title;

  const noteEl = $('readerFilterNote');
  if (item.filterReason && item.filterReason !== 'Included in your edition') {
    noteEl.textContent = item.filterReason;
    noteEl.hidden = false;
  } else {
    noteEl.hidden = true;
  }

  $('readerBody').innerHTML = item.contentHtml || `<p>${esc(item.excerpt || '')}</p>`;
  $('readerOriginalLink').href = item.url || '#';

  const saveBtn = $('readerSaveBtn');
  saveBtn.classList.toggle('is-active', Boolean(item.saved));
  saveBtn.setAttribute('aria-label', item.saved ? 'Remove bookmark' : 'Save piece');

  const muteBtn = $('readerMuteBtn');
  muteBtn.classList.toggle('is-active', item.decision === 'quiet');
  muteBtn.setAttribute('title', item.decision === 'quiet' ? 'Restore to edition' : 'Quiet this piece');
}

function renderSources() {
  const container = $('sourceRows');
  if (!container) return;

  if (state.sources.length === 0) {
    container.innerHTML = `
      <div class="empty-block">
        <div class="empty-title">No sources yet</div>
        <div class="empty-sub">Add a Substack newsletter, X writer, or Instagram account above.</div>
      </div>
    `;
    return;
  }

  container.innerHTML = state.sources.map((src) => {
    const dotClass = src.status === 'ok' ? 'is-ok' : src.status === 'limited' ? 'is-limited' : '';
    const platformLabel = PLATFORM_LABELS[src.platform] || src.platform;
    const statusText = src.statusNote || 'Ready to sync';
    return `
      <div class="source-row-card">
        <div class="source-row-main">
          <div class="source-row-title">
            <span class="status-dot ${dotClass}"></span>
            <span>${esc(src.name || src.handleOrDomain)}</span>
            <span class="rule-chip">${esc(platformLabel)}</span>
          </div>
          <div class="source-row-meta">${esc(src.handleOrDomain)} · ${esc(statusText)}</div>
        </div>
        <button class="btn-ghost btn-compact" type="button" data-remove-source="${esc(src.id)}">Remove</button>
      </div>
    `;
  }).join('');
}

function renderTagPreviews() {
  const renderChips = (inputVal, targetId) => {
    const tags = String(inputVal || '').split(',').map((t) => t.trim()).filter(Boolean);
    $(targetId).innerHTML = tags.map((t) => `<span class="rule-chip">${esc(t)}</span>`).join('');
  };
  renderChips($('keepTopicsInput').value, 'keepTagPreview');
  renderChips($('muteTopicsInput').value, 'muteTagPreview');
}

function renderRules() {
  $('rulePrompt').value = state.rules.prompt || '';
  $('keepTopicsInput').value = (state.rules.keepTopics || []).join(', ');
  $('muteTopicsInput').value = (state.rules.muteTopics || []).join(', ');
  $('hidePromosToggle').checked = state.rules.hidePromos !== false;
  $('smartFilterToggle').checked = Boolean(state.rules.useSmartFilter);
  renderTagPreviews();
}

function setView(viewName) {
  state.view = viewName;
  const isFeedView = viewName === 'today' || viewName === 'saved' || viewName === 'quieted';

  document.querySelectorAll('.nav-item[data-view], .mobile-tab[data-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.view === viewName);
  });

  $('workspace').classList.toggle('is-single-pane', !isFeedView);
  $('viewFeed').hidden = !isFeedView;
  $('viewSources').hidden = viewName !== 'sources';
  $('viewRules').hidden = viewName !== 'rules';

  if (!isDesktop()) {
    $('readerPane').classList.remove('is-open');
  }

  if (isFeedView) {
    renderFeed();
  } else if (viewName === 'sources') {
    renderSources();
  } else if (viewName === 'rules') {
    renderRules();
  }
}

function applyServerState(data) {
  if (Array.isArray(data.sources)) state.sources = data.sources;
  if (Array.isArray(data.items)) state.items = data.items;
  if (data.rules) state.rules = data.rules;
  if (data.meta) state.meta = data.meta;

  syncCountsAndSidebar();
  if (state.view === 'sources') {
    renderSources();
  } else if (state.view === 'rules') {
    renderRules();
  } else {
    renderFeed();
  }
}

const PROMO_PATTERNS_BROWSER = [
  /\bpromo\s*code\b/i,
  /\bdiscount\s*code\b/i,
  /\buse\s+code\b/i,
  /\bgiveaway\b/i,
  /\bsponsored\b/i,
  /\b\d{1,3}%\s*off\b/i,
  /\blimited[\s-]time\s+offer\b/i,
  /\baffiliate\s+link\b/i
];

function escapeRegexBrowser(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTermBrowser(haystack, term) {
  const clean = String(term || '').trim().toLowerCase();
  if (!clean) return false;
  if (clean.length <= 3 || !clean.includes(' ')) {
    const re = new RegExp(`\\b${escapeRegexBrowser(clean)}\\b`, 'i');
    return re.test(haystack);
  }
  return haystack.includes(clean);
}

function parsePromptDirectivesBrowser(prompt = '') {
  const keepPhrases = [];
  const mutePhrases = [];
  const clauses = String(prompt || '')
    .split(/[.!?\n;]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const clause of clauses) {
    const muteMatch = clause.match(/^(?:hide|mute|avoid|no|quiet|skip|exclude)\s+(.+)$/i);
    const keepMatch = clause.match(/^(?:keep|prefer|focus on|prioritize|include|show)\s+(.+)$/i);

    const extractList = (raw) => raw
      .split(/,|\band\b/i)
      .map((s) => s.replace(/^(?:on|about|posts?|pieces?|articles?|content)\s+/i, '').trim().toLowerCase())
      .filter((s) => s.length >= 2 && s.length <= 40);

    if (muteMatch) {
      mutePhrases.push(...extractList(muteMatch[1]));
    } else if (keepMatch) {
      keepPhrases.push(...extractList(keepMatch[1]));
    }
  }

  return {
    keepPhrases: [...new Set(keepPhrases)],
    mutePhrases: [...new Set(mutePhrases)]
  };
}

function stripTagsBrowser(html = '') {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
}

function sanitizeHtmlBrowser(rawHtml = '') {
  const doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
  const blocked = doc.querySelectorAll(
    'script, style, iframe, object, embed, form, noscript, .subscription-widget-wrap, .subscribe-widget, .captioned-button-wrap'
  );
  blocked.forEach((el) => el.remove());

  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') || '').trim();
    const w = img.getAttribute('width');
    const h = img.getAttribute('height');
    if ((w === '1' && h === '1') || /eotrx\.substackcdn\.com/i.test(src)) {
      img.remove();
    }
  });

  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const val = (attr.value || '').trim();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if ((name === 'href' || name === 'src') && /^(?:javascript|vbscript|data:text\/html):/i.test(val)) {
        el.removeAttribute(attr.name);
      }
    }
  });

  return doc.body?.innerHTML || '';
}

function applyLocalRulesBrowser(items = [], rules = {}) {
  const keepTopics = (rules.keepTopics || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  const muteTopics = (rules.muteTopics || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  const { keepPhrases, mutePhrases } = parsePromptDirectivesBrowser(rules.prompt || '');
  const allMute = [...new Set([...muteTopics, ...mutePhrases])];
  const allKeep = [...new Set([...keepTopics, ...keepPhrases])];
  const hidePromos = rules.hidePromos !== false;

  return items.map((item) => {
    if (item.overrideDecision === 'keep') {
      return {
        ...item,
        decision: 'keep',
        filterReason: item.sourceId === 'clipped' ? 'Saved by you' : 'Restored by you',
        priorityScore: 95
      };
    }
    if (item.overrideDecision === 'quiet') {
      return {
        ...item,
        decision: 'quiet',
        filterReason: 'Quieted by you',
        priorityScore: -50
      };
    }

    const bodySample = stripTagsBrowser(item.contentHtml || '').slice(0, 2500);
    const haystack = `${item.title || ''} ${item.excerpt || ''} ${bodySample}`.toLowerCase();

    if (hidePromos) {
      const promoHit = PROMO_PATTERNS_BROWSER.find((re) => re.test(haystack));
      if (promoHit) {
        return {
          ...item,
          decision: 'quiet',
          filterReason: 'Quieted: promo or giveaway',
          priorityScore: -20
        };
      }
    }

    const muteHit = allMute.find((term) => matchesTermBrowser(haystack, term));
    if (muteHit) {
      return {
        ...item,
        decision: 'quiet',
        filterReason: `Quieted by topic: ${muteHit}`,
        priorityScore: -10
      };
    }

    const keepHits = allKeep.filter((term) => matchesTermBrowser(haystack, term));
    const ageHours = Math.max(0, (Date.now() - new Date(item.publishedAt || Date.now()).getTime()) / 3600000);
    const recencyScore = Math.max(0, 30 - Math.min(30, ageHours / 4));
    const priorityScore = Math.round(recencyScore + keepHits.length * 15);

    return {
      ...item,
      decision: 'keep',
      filterReason: keepHits.length > 0
        ? `Matches your focus: ${keepHits[0]}`
        : 'Included in your edition',
      priorityScore
    };
  });
}

function saveStaticStore() {
  if (state.mode !== 'static') return;
  try {
    const overrides = {};
    const saved = {};
    const read = {};
    for (const item of state.items) {
      if (item.overrideDecision) overrides[item.id] = item.overrideDecision;
      if (item.saved) saved[item.id] = true;
      if (item.read) read[item.id] = true;
    }
    localStorage.setItem(STATIC_STORAGE_KEY, JSON.stringify({
      sources: state.sources,
      rules: state.rules,
      items: state.items,
      overrides,
      saved,
      read,
      lastSyncAt: state.meta?.lastSyncAt || null
    }));
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeStaticSourceInput(platform, rawInput) {
  const clean = String(rawInput || '').trim();
  if (platform === 'substack') {
    let host = clean.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
    if (!host.includes('.')) host = `${host}.substack.com`;
    return host;
  }
  let handle = clean.replace(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|instagram\.com)\//i, '').replace(/\/.*$/, '');
  if (!handle.startsWith('@')) handle = `@${handle}`;
  return handle.toLowerCase();
}

function hashIdBrowser(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

async function fetchSubstackSourceBrowser(source) {
  const feedUrl = `https://${source.handleOrDomain}/feed`;
  const endpoint = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feedUrl)}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12000);
  try {
    const res = await fetch(endpoint, { signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.status !== 'ok' || !Array.isArray(data.items)) {
      throw new Error('Feed unavailable');
    }
    const feedTitle = data.feed?.title || source.name || source.handleOrDomain;
    const nowIso = new Date().toISOString();
    const items = data.items.slice(0, 12).map((entry) => {
      const cleanHtml = sanitizeHtmlBrowser(entry.content || entry.description || '');
      const plain = stripTagsBrowser(cleanHtml);
      const words = plain ? plain.split(/\s+/).length : 0;
      const excerpt = plain.length > 220 ? `${plain.slice(0, 217).trim()}...` : plain;
      const rawDate = String(entry.pubDate || '').trim();
      const parsedDate = rawDate && !rawDate.includes('T')
        ? new Date(`${rawDate.replace(' ', 'T')}Z`)
        : new Date(rawDate || Date.now());
      const publishedAt = Number.isNaN(parsedDate.getTime()) ? nowIso : parsedDate.toISOString();
      const link = entry.link || `https://${source.handleOrDomain}`;
      return {
        id: `sub_${hashIdBrowser(link)}`,
        sourceId: source.id,
        platform: 'substack',
        author: entry.author || feedTitle,
        handleOrDomain: source.handleOrDomain,
        title: entry.title || 'Untitled essay',
        excerpt,
        contentHtml: cleanHtml || `<p>${esc(excerpt)}</p>`,
        url: link,
        publishedAt,
        readMinutes: Math.max(1, Math.round(words / 220)),
        overrideDecision: null,
        saved: false,
        read: false,
        fetchedAt: nowIso
      };
    });
    return { ok: true, name: feedTitle, items };
  } finally {
    clearTimeout(timer);
  }
}

async function refreshStaticEdition() {
  const existingById = new Map(state.items.map((item) => [item.id, item]));
  const substackSources = state.sources.filter((s) => s.platform === 'substack');
  const nextItemsBySource = new Map();

  await Promise.all(substackSources.map(async (src) => {
    try {
      const res = await fetchSubstackSourceBrowser(src);
      src.name = res.name || src.name;
      src.status = 'ok';
      src.statusNote = `Synced ${res.items.length} essays`;
      nextItemsBySource.set(src.id, res.items.map((item) => {
        const prev = existingById.get(item.id);
        return prev
          ? { ...item, saved: Boolean(prev.saved), read: Boolean(prev.read), overrideDecision: prev.overrideDecision || null }
          : item;
      }));
    } catch {
      const kept = state.items.filter((i) => i.sourceId === src.id);
      src.status = kept.length > 0 ? 'ok' : 'limited';
      src.statusNote = kept.length > 0 ? 'Kept previous essays (feed timed out)' : 'Feed temporarily unavailable';
      nextItemsBySource.set(src.id, kept);
    }
  }));

  const mergedItems = [];
  for (const src of state.sources) {
    if (src.platform === 'substack') {
      mergedItems.push(...(nextItemsBySource.get(src.id) || []));
    } else {
      mergedItems.push(...state.items.filter((i) => i.sourceId === src.id));
    }
  }
  mergedItems.push(...state.items.filter((i) => i.sourceId === 'clipped'));

  state.items = applyLocalRulesBrowser(mergedItems, state.rules);
  state.meta = {
    ...state.meta,
    lastSyncAt: new Date().toISOString(),
    lanUrl: `${window.location.origin}${window.location.pathname}`
  };
  saveStaticStore();
  applyServerState({ sources: state.sources, items: state.items, rules: state.rules, meta: state.meta });
}

async function selectItem(itemId, openMobileSheet = true) {
  state.selectedId = itemId;
  renderFeed();

  if (!isDesktop() && openMobileSheet) {
    $('readerPane').classList.add('is-open');
    $('readerScroll').scrollTop = 0;
  }

  const item = state.items.find((i) => i.id === itemId);
  if (item && !item.read) {
    item.read = true;
    if (state.mode === 'static') {
      saveStaticStore();
      renderFeed();
      return;
    }
    try {
      await apiJson(`/api/items/${encodeURIComponent(itemId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ read: true })
      });
      renderFeed();
    } catch {
      // Non-critical read marker update
    }
  }
}

async function patchItem(itemId, patch, toastMessage = '') {
  if (state.mode === 'static') {
    const idx = state.items.findIndex((i) => i.id === itemId);
    if (idx === -1) return;
    state.items[idx] = { ...state.items[idx], ...patch };
    if ('overrideDecision' in patch) {
      state.items = applyLocalRulesBrowser(state.items, state.rules);
    }
    saveStaticStore();
    applyServerState({ items: state.items });
    if (toastMessage) showToast(toastMessage);
    return;
  }
  try {
    const data = await apiJson(`/api/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch)
    });
    applyServerState(data);
    if (toastMessage) showToast(toastMessage);
  } catch (err) {
    showToast(err.message || 'Could not update piece');
  }
}

async function refreshEdition() {
  if (state.isRefreshing) return;
  state.isRefreshing = true;
  const btns = [$('refreshBtnDesktop'), $('refreshBtnMobile'), $('refreshFromSourcesBtn')].filter(Boolean);
  btns.forEach((b) => {
    b.disabled = true;
    b.classList.add('is-spinning');
  });

  try {
    if (state.mode === 'static') {
      await refreshStaticEdition();
      showToast('Edition updated');
      return;
    }
    const data = await apiJson('/api/refresh', {
      method: 'POST',
      body: JSON.stringify({ smart: true })
    });
    applyServerState(data);
    showToast('Edition updated');
  } catch (err) {
    showToast(err.message || 'Sync failed');
  } finally {
    state.isRefreshing = false;
    btns.forEach((b) => {
      b.disabled = false;
      b.classList.remove('is-spinning');
    });
  }
}

function bindEvents() {
  $('themeToggleDesktop')?.addEventListener('click', toggleTheme);
  $('themeToggleMobile')?.addEventListener('click', toggleTheme);

  $('refreshBtnDesktop')?.addEventListener('click', refreshEdition);
  $('refreshBtnMobile')?.addEventListener('click', refreshEdition);
  $('refreshFromSourcesBtn')?.addEventListener('click', refreshEdition);

  document.querySelectorAll('.nav-item[data-view], .mobile-tab[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  document.querySelectorAll('#editionControls .seg-btn[data-platform]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.platform = btn.dataset.platform;
      document.querySelectorAll('#editionControls .seg-btn[data-platform]').forEach((b) => {
        const active = b.dataset.platform === state.platform;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderFeed();
    });
  });

  $('searchInput')?.addEventListener('input', (e) => {
    state.search = e.target.value || '';
    renderFeed();
  });

  $('feedList')?.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      e.stopPropagation();
      const id = actionBtn.dataset.id;
      const action = actionBtn.dataset.action;
      const item = state.items.find((i) => i.id === id);
      if (!item) return;

      if (action === 'save') {
        patchItem(id, { saved: !item.saved }, item.saved ? 'Removed from Saved' : 'Saved');
      } else if (action === 'quiet') {
        patchItem(id, { overrideDecision: 'quiet' }, 'Moved to Quieted');
      } else if (action === 'restore') {
        patchItem(id, { overrideDecision: 'keep' }, 'Restored to edition');
      }
      return;
    }

    const card = e.target.closest('.feed-card[data-id]');
    if (card) {
      selectItem(card.dataset.id, true);
    }
  });

  $('feedList')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('.feed-card[data-id]');
      if (card && e.target === card) {
        e.preventDefault();
        selectItem(card.dataset.id, true);
      }
    }
  });

  $('readerBackBtn')?.addEventListener('click', () => {
    $('readerPane').classList.remove('is-open');
  });

  $('readerSaveBtn')?.addEventListener('click', () => {
    const item = state.items.find((i) => i.id === state.selectedId);
    if (!item) return;
    patchItem(item.id, { saved: !item.saved }, item.saved ? 'Removed from Saved' : 'Saved');
  });

  $('readerMuteBtn')?.addEventListener('click', () => {
    const item = state.items.find((i) => i.id === state.selectedId);
    if (!item) return;
    const nextOverride = item.decision === 'quiet' ? 'keep' : 'quiet';
    patchItem(item.id, { overrideDecision: nextOverride }, nextOverride === 'quiet' ? 'Moved to Quieted' : 'Restored to edition');
  });

  // Sources view events
  document.querySelectorAll('#sourcePlatformPicker [data-add-platform]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.addPlatform = btn.dataset.addPlatform;
      document.querySelectorAll('#sourcePlatformPicker [data-add-platform]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.addPlatform === state.addPlatform);
      });
      const cfg = SOURCE_HINTS[state.addPlatform] || SOURCE_HINTS.substack;
      $('sourceInput').placeholder = cfg.placeholder;
      $('sourceHint').textContent = cfg.hint;
    });
  });

  $('addSourceForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('sourceInput').value.trim();
    if (!input) return;
    const btn = $('addSourceBtn');
    btn.disabled = true;
    try {
      if (state.mode === 'static') {
        const handleOrDomain = normalizeStaticSourceInput(state.addPlatform, input);
        if (state.sources.some((s) => s.platform === state.addPlatform && s.handleOrDomain === handleOrDomain)) {
          throw new Error('Source already added');
        }
        const newSrc = {
          id: `src_${state.addPlatform}_${hashIdBrowser(handleOrDomain)}`,
          platform: state.addPlatform,
          name: handleOrDomain,
          handleOrDomain,
          status: state.addPlatform === 'substack' ? 'ok' : 'limited',
          statusNote: state.addPlatform === 'substack'
            ? 'Ready to sync'
            : state.addPlatform === 'x'
              ? 'X live sync requires local server'
              : 'Instagram blocks automatic feed lookup'
        };
        state.sources.push(newSrc);
        if (state.addPlatform === 'substack') {
          try {
            const res = await fetchSubstackSourceBrowser(newSrc);
            newSrc.name = res.name || newSrc.name;
            newSrc.statusNote = `Synced ${res.items.length} essays`;
            state.items = applyLocalRulesBrowser([...res.items, ...state.items], state.rules);
          } catch {
            newSrc.statusNote = 'Added (click Refresh to sync)';
          }
        }
        $('sourceInput').value = '';
        saveStaticStore();
        applyServerState({ sources: state.sources, items: state.items });
        showToast('Source added');
        return;
      }
      const data = await apiJson('/api/sources', {
        method: 'POST',
        body: JSON.stringify({ platform: state.addPlatform, input })
      });
      $('sourceInput').value = '';
      applyServerState(data);
      showToast('Source added');
    } catch (err) {
      showToast(err.message || 'Could not add source');
    } finally {
      btn.disabled = false;
    }
  });

  $('clipForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('clipInput').value.trim();
    if (!url) return;
    const btn = $('clipBtn');
    btn.disabled = true;
    try {
      if (state.mode === 'static') {
        const host = url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/.*$/, '');
        const platform = /x\.com|twitter\.com/i.test(host) ? 'x' : /instagram\.com/i.test(host) ? 'instagram' : 'substack';
        const nowIso = new Date().toISOString();
        const clipped = {
          id: `clip_${hashIdBrowser(url)}_${Date.now().toString(36)}`,
          sourceId: 'clipped',
          platform,
          author: host || 'Saved link',
          handleOrDomain: host || 'clipped',
          title: url,
          excerpt: 'Saved link in your reading room.',
          contentHtml: `<p>Saved link: <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></p>`,
          url,
          publishedAt: nowIso,
          readMinutes: 1,
          overrideDecision: 'keep',
          saved: true,
          read: false,
          fetchedAt: nowIso
        };
        state.items = applyLocalRulesBrowser([clipped, ...state.items], state.rules);
        $('clipInput').value = '';
        saveStaticStore();
        state.selectedId = clipped.id;
        applyServerState({ items: state.items });
        showToast('Saved to edition');
        return;
      }
      const data = await apiJson('/api/clip', {
        method: 'POST',
        body: JSON.stringify({ url })
      });
      $('clipInput').value = '';
      applyServerState(data);
      if (data.item?.id) state.selectedId = data.item.id;
      showToast('Saved to edition');
    } catch (err) {
      showToast(err.message || 'Could not save link');
    } finally {
      btn.disabled = false;
    }
  });

  $('copyLanBtn')?.addEventListener('click', async () => {
    const url = $('lanUrlText').textContent;
    try {
      await navigator.clipboard.writeText(url);
      showToast('Phone address copied');
    } catch {
      showToast(url);
    }
  });

  $('sourceRows')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-remove-source]');
    if (!btn) return;
    const id = btn.dataset.removeSource;
    btn.disabled = true;
    try {
      if (state.mode === 'static') {
        state.sources = state.sources.filter((s) => s.id !== id);
        state.items = state.items.filter((i) => i.sourceId !== id);
        saveStaticStore();
        applyServerState({ sources: state.sources, items: state.items });
        showToast('Source removed');
        return;
      }
      const data = await apiJson(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' });
      applyServerState(data);
      showToast('Source removed');
    } catch (err) {
      showToast(err.message || 'Could not remove source');
      btn.disabled = false;
    }
  });

  // Rules view events
  $('keepTopicsInput')?.addEventListener('input', renderTagPreviews);
  $('muteTopicsInput')?.addEventListener('input', renderTagPreviews);

  const submitRules = async (reapplySmart = false) => {
    const saveBtn = $('saveRulesBtn');
    const smartBtn = $('runSmartNowBtn');
    saveBtn.disabled = true;
    smartBtn.disabled = true;
    $('rulesFeedback').textContent = reapplySmart ? 'Running smart pass...' : 'Saving...';

    try {
      if (state.mode === 'static') {
        const parseCsv = (val) => String(val || '').split(',').map((t) => t.trim()).filter(Boolean);
        state.rules = {
          prompt: $('rulePrompt').value,
          keepTopics: parseCsv($('keepTopicsInput').value),
          muteTopics: parseCsv($('muteTopicsInput').value),
          hidePromos: $('hidePromosToggle').checked,
          useSmartFilter: $('smartFilterToggle').checked
        };
        state.items = applyLocalRulesBrowser(state.items, state.rules);
        saveStaticStore();
        applyServerState({ items: state.items, rules: state.rules });
        $('rulesFeedback').textContent = reapplySmart ? 'Rules applied' : 'Rules saved';
        showToast(reapplySmart ? 'Rules applied' : 'Rules saved');
        return;
      }
      const data = await apiJson('/api/rules', {
        method: 'POST',
        body: JSON.stringify({
          prompt: $('rulePrompt').value,
          keepTopics: $('keepTopicsInput').value,
          muteTopics: $('muteTopicsInput').value,
          hidePromos: $('hidePromosToggle').checked,
          useSmartFilter: $('smartFilterToggle').checked,
          reapplySmart
        })
      });
      applyServerState(data);
      $('rulesFeedback').textContent = reapplySmart ? 'Smart filter applied' : 'Rules saved';
      showToast(reapplySmart ? 'Smart filter applied' : 'Rules saved');
    } catch (err) {
      $('rulesFeedback').textContent = err.message || 'Could not save rules';
    } finally {
      saveBtn.disabled = false;
      smartBtn.disabled = false;
    }
  };

  $('rulesForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitRules(false);
  });

  $('runSmartNowBtn')?.addEventListener('click', () => submitRules(true));

  // Desktop keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    if (e.key === 'r') {
      e.preventDefault();
      refreshEdition();
      return;
    }
    if (state.view !== 'today' && state.view !== 'saved' && state.view !== 'quieted') return;
    const visible = getItemsForView(state.view);
    if (visible.length === 0) return;

    if (e.key === 'j' || e.key === 'k') {
      e.preventDefault();
      const idx = visible.findIndex((i) => i.id === state.selectedId);
      const nextIdx = e.key === 'j'
        ? Math.min(visible.length - 1, idx + 1)
        : Math.max(0, idx <= 0 ? 0 : idx - 1);
      selectItem(visible[nextIdx].id, false);
    } else if (e.key === 's' && state.selectedId) {
      e.preventDefault();
      const item = state.items.find((i) => i.id === state.selectedId);
      if (item) {
        patchItem(item.id, { saved: !item.saved }, item.saved ? 'Removed from Saved' : 'Saved');
      }
    }
  });
}

async function bootStaticMode() {
  state.mode = 'static';
  let edition = { sources: [], items: [], rules: state.rules, meta: {} };
  try {
    const res = await fetch('./data/edition.json');
    if (res.ok) {
      edition = await res.json();
    }
  } catch {
    // Use empty fallback if edition.json unavailable
  }

  let stored = null;
  try {
    const raw = localStorage.getItem(STATIC_STORAGE_KEY);
    if (raw) stored = JSON.parse(raw);
  } catch {
    stored = null;
  }

  const sources = Array.isArray(stored?.sources) ? stored.sources : (edition.sources || []);
  const rules = stored?.rules || edition.rules || state.rules;
  const baseItems = Array.isArray(stored?.items) && stored.items.length > 0
    ? stored.items
    : (edition.items || []);

  const overrides = stored?.overrides || {};
  const savedMap = stored?.saved || {};
  const readMap = stored?.read || {};

  const mergedItems = baseItems.map((item) => ({
    ...item,
    overrideDecision: overrides[item.id] !== undefined ? overrides[item.id] : (item.overrideDecision || null),
    saved: savedMap[item.id] !== undefined ? Boolean(savedMap[item.id]) : Boolean(item.saved),
    read: readMap[item.id] !== undefined ? Boolean(readMap[item.id]) : Boolean(item.read)
  }));

  const filteredItems = applyLocalRulesBrowser(mergedItems, rules);
  const meta = {
    lastSyncAt: stored?.lastSyncAt || edition.meta?.lastSyncAt || null,
    lanUrl: `${window.location.origin}${window.location.pathname}`
  };

  applyServerState({ sources, items: filteredItems, rules, meta });
  saveStaticStore();
  setView('today');
}

async function boot() {
  initTheme();
  bindEvents();
  const isKnownStaticHost = window.location.hostname.endsWith('github.io') || window.location.protocol === 'file:';
  if (isKnownStaticHost) {
    await bootStaticMode();
    return;
  }
  try {
    const data = await apiJson('/api/state');
    state.mode = 'server';
    applyServerState(data);
    setView('today');
  } catch {
    await bootStaticMode();
  }
}

boot();
