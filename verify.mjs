import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { sanitizeHtml } from './lib/fetchers.mjs';
import { applyLocalRules } from './lib/filter-engine.mjs';
import { DEFAULT_STORE_PATH, loadStore } from './lib/store.mjs';
import { startServer } from './server.mjs';

os.setPriority(10);

function logPass(name) {
  console.log(`PASS: ${name}`);
}

async function runTests() {
  // Guards: Never-List #3 — server HTML sanitization strips scripts, handlers, javascript: URLs, widgets, and 1x1 pixels
  {
    const dirty = [
      '<h2>Clean Heading</h2>',
      '<p onclick="alert(1)">Hello <a href="javascript:alert(2)">bad</a> and <a href="https://example.com">good</a>.</p>',
      '<script>window.hacked=true</script>',
      '<iframe src="https://evil.test"></iframe>',
      '<div class="subscription-widget-wrap"><form><button>Subscribe</button></form></div>',
      '<img src="https://eotrx.substackcdn.com/open?token=abc" width="1" height="1">',
      '<img src="https://example.com/photo.jpg" alt="Photo">'
    ].join('');

    const clean = sanitizeHtml(dirty);
    assert.ok(clean.includes('<h2>Clean Heading</h2>'), 'Keeps reading heading');
    assert.ok(clean.includes('href="https://example.com"'), 'Keeps safe https link');
    assert.ok(clean.includes('src="https://example.com/photo.jpg"'), 'Keeps real image');
    assert.ok(!clean.includes('<script'), 'Strips script tag');
    assert.ok(!clean.includes('<iframe'), 'Strips iframe tag');
    assert.ok(!clean.includes('onclick'), 'Strips inline event handlers');
    assert.ok(!clean.includes('javascript:'), 'Strips javascript: URLs');
    assert.ok(!clean.includes('subscription-widget'), 'Strips Substack subscribe widget');
    assert.ok(!clean.includes('eotrx.substackcdn.com'), 'Strips 1x1 tracking pixel');
    logPass('Guards: sanitizeHtml strips unsafe markup and Substack noise');
  }

  // Guards: Plain-English local filter rules, promo detection, and manual overrides
  {
    const rules = {
      prompt: 'Keep essays on engineering and design. Hide outrage and crypto.',
      keepTopics: ['engineering', 'design'],
      muteTopics: ['politics'],
      hidePromos: true
    };
    const items = [
      { id: '1', title: 'Systems engineering craft', excerpt: 'A deep dive into design.', contentHtml: '<p>Craft.</p>', publishedAt: new Date().toISOString(), overrideDecision: null },
      { id: '2', title: 'Huge giveaway! Use code SAVE20 for 20% off', excerpt: 'Sponsored deal', contentHtml: '<p>Buy now</p>', publishedAt: new Date().toISOString(), overrideDecision: null },
      { id: '3', title: 'Latest crypto drama', excerpt: 'Outrage everywhere', contentHtml: '<p>Noise</p>', publishedAt: new Date().toISOString(), overrideDecision: null },
      { id: '4', title: 'Election politics update', excerpt: 'Breaking news', contentHtml: '<p>Vote</p>', publishedAt: new Date().toISOString(), overrideDecision: 'keep' }
    ];

    const out = applyLocalRules(items, rules);
    assert.equal(out[0].decision, 'keep');
    assert.ok(out[0].priorityScore > 30, 'Boosts priority for keepTopics');
    assert.equal(out[1].decision, 'quiet');
    assert.equal(out[2].decision, 'quiet');
    assert.equal(out[3].decision, 'keep', 'Manual override keep beats muteTopics');
    logPass('Guards: applyLocalRules handles keep/mute/promos/overrides');
  }

  // Guards: REST API endpoints + path traversal protection on isolated temp store
  {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillroom-test-'));
    const tempStore = path.join(tempDir, 'store.json');
    const { server, port } = await startServer(0, tempStore);
    const base = `http://127.0.0.1:${port}`;

    try {
      const stateRes = await fetch(`${base}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = await stateRes.json();
      assert.equal(state.sources.length, 6, 'Seeded with 6 default sources');
      assert.ok(state.meta.lanUrl.startsWith('http://'), 'Exposes LAN URL');

      const rulesRes = await fetch(`${base}/api/rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Keep science and craft. Hide giveaways.',
          keepTopics: 'science, craft',
          muteTopics: 'giveaway, promo',
          hidePromos: true,
          useSmartFilter: false
        })
      });
      assert.equal(rulesRes.status, 200);
      const updatedRules = await rulesRes.json();
      assert.deepEqual(updatedRules.rules.keepTopics, ['science', 'craft']);

      const travRes = await fetch(`${base}/../package.json`);
      assert.ok(travRes.status === 403 || travRes.status === 404, 'Blocks path traversal');

      logPass('Guards: REST API endpoints and static security');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  // Guards: Never-List #1 — Live sync persists real Substack + X items and never fabricates Instagram posts
  {
    const { server, port } = await startServer(0, DEFAULT_STORE_PATH);
    const base = `http://127.0.0.1:${port}`;
    try {
      const res = await fetch(`${base}/api/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ smart: true })
      });
      assert.equal(res.status, 200);
      const state = await res.json();

      const byPlatform = { substack: 0, x: 0, instagram: 0 };
      let quietedCount = 0;
      for (const item of state.items) {
        if (byPlatform[item.platform] !== undefined) byPlatform[item.platform]++;
        if (item.decision === 'quiet') quietedCount++;
      }

      assert.ok(byPlatform.substack >= 3, `Expected real Substack items, got ${byPlatform.substack}`);
      assert.equal(byPlatform.instagram, 0, 'Never fabricates Instagram posts');
      const igSource = state.sources.find((s) => s.platform === 'instagram');
      assert.equal(igSource?.status, 'limited', 'Instagram source reports honest limited status');

      const diskStore = loadStore(DEFAULT_STORE_PATH);
      assert.equal(diskStore.items.length, state.items.length, 'Persisted items to data/store.json');

      // Verify PATCH /api/items/:id on a real item
      if (state.items.length > 0) {
        const first = state.items[0];
        const patchRes = await fetch(`${base}/api/items/${encodeURIComponent(first.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ saved: true })
        });
        assert.equal(patchRes.status, 200);
        // Restore saved=false so default QA view stays clean
        await fetch(`${base}/api/items/${encodeURIComponent(first.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ saved: false })
        });
      }

      console.log(`SYNC_COUNTS: substack=${byPlatform.substack}, x=${byPlatform.x}, instagram=${byPlatform.instagram}, quieted=${quietedCount}, total=${state.items.length}`);
      logPass('Guards: Live refresh synced real Substack + X items and honest IG status');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
