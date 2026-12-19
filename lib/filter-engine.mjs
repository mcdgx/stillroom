import { extractBalancedJson, runGrokPrompt, stripTags } from './fetchers.mjs';

const PROMO_PATTERNS = [
  /\bpromo\s*code\b/i,
  /\bdiscount\s*code\b/i,
  /\buse\s+code\b/i,
  /\bgiveaway\b/i,
  /\bsponsored\b/i,
  /\b\d{1,3}%\s*off\b/i,
  /\blimited[\s-]time\s+offer\b/i,
  /\baffiliate\s+link\b/i
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesTerm(haystack, term) {
  const clean = String(term || '').trim().toLowerCase();
  if (!clean) return false;
  if (clean.length <= 3 || !clean.includes(' ')) {
    const re = new RegExp(`\\b${escapeRegex(clean)}\\b`, 'i');
    return re.test(haystack);
  }
  return haystack.includes(clean);
}

export function parsePromptDirectives(prompt = '') {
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

export function applyLocalRules(items = [], rules = {}) {
  const keepTopics = (rules.keepTopics || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  const muteTopics = (rules.muteTopics || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  const { keepPhrases, mutePhrases } = parsePromptDirectives(rules.prompt || '');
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

    const bodySample = stripTags(item.contentHtml || '').slice(0, 2500);
    const haystack = `${item.title || ''} ${item.excerpt || ''} ${bodySample}`.toLowerCase();

    if (hidePromos) {
      const promoHit = PROMO_PATTERNS.find((re) => re.test(haystack));
      if (promoHit) {
        return {
          ...item,
          decision: 'quiet',
          filterReason: 'Quieted: promo or giveaway',
          priorityScore: -20
        };
      }
    }

    const muteHit = allMute.find((term) => matchesTerm(haystack, term));
    if (muteHit) {
      return {
        ...item,
        decision: 'quiet',
        filterReason: `Quieted by topic: ${muteHit}`,
        priorityScore: -10
      };
    }

    const keepHits = allKeep.filter((term) => matchesTerm(haystack, term));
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

export async function applySmartFilter(items = [], rules = {}) {
  if (!rules?.useSmartFilter || !String(rules?.prompt || '').trim()) {
    return items;
  }

  const candidates = items
    .filter((item) => !item.overrideDecision)
    .slice(0, 24);

  if (candidates.length === 0) return items;

  const compact = candidates.map((item) => ({
    id: item.id,
    platform: item.platform,
    author: item.author,
    title: item.title,
    excerpt: String(item.excerpt || '').slice(0, 180)
  }));

  const prompt = [
    `You are a calm editorial curator. Filter these reading items according to the user's plain-English rules: "${rules.prompt.trim()}".`,
    `Items JSON: ${JSON.stringify(compact)}`,
    'Return ONLY a raw JSON array (no markdown, no commentary) with one object per item:',
    '[{"id":"...","decision":"keep"|"quiet","reason":"short 3-7 word calm reason"}].'
  ].join(' ');

  try {
    const rawOut = await runGrokPrompt(prompt, 22000);
    const jsonSlice = extractBalancedJson(rawOut, '[');
    if (!jsonSlice) return items;
    const decisions = JSON.parse(jsonSlice);
    if (!Array.isArray(decisions)) return items;

    const byId = new Map();
    for (const entry of decisions) {
      if (!entry?.id) continue;
      if (entry.decision !== 'keep' && entry.decision !== 'quiet') continue;
      byId.set(entry.id, {
        decision: entry.decision,
        reason: String(entry.reason || '').trim()
      });
    }

    return items.map((item) => {
      if (item.overrideDecision) return item;
      const smart = byId.get(item.id);
      if (!smart) return item;
      return {
        ...item,
        decision: smart.decision,
        filterReason: smart.reason || item.filterReason,
        priorityScore: smart.decision === 'keep' ? Math.max(item.priorityScore || 0, 10) : -15
      };
    });
  } catch {
    return items;
  }
}
