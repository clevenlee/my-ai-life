import assert from 'node:assert/strict';
import test from 'node:test';

import { renderMarkdown } from '../../web/src/utils/markdown.ts';
import { mergeTimelineNodesToGroup } from '../../web/src/utils/harness.ts';
import * as formatUtils from '../../web/src/utils/format.ts';

// Helper to mock minimal browser globals for client.ts tests in Node
function withBrowserGlobals({ origin = 'https://app.example.com', pathname = '/', token = 'sess_tok_demo_123' }, fn) {
  const prevWindow = globalThis.window;
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  if (token) store.set('mal_session_token', token);

  globalThis.window = {
    location: {
      origin,
      pathname,
      href: `${origin}${pathname}`,
    },
  };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };

  const restore = () => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
  };

  try {
    const res = fn();
    if (res && typeof res.then === 'function') {
      return res.finally(restore);
    }
    restore();
    return res;
  } catch (err) {
    restore();
    throw err;
  }
}

test('renderMarkdown: links containing __, ~~, and backticks never corrupt href or allow attribute breakout', () => {
  const pyHtml = renderMarkdown('[doc](https://docs.python.org/3/datamodel.html#object.__init__)');
  assert.match(pyHtml, /href="https:\/\/docs\.python\.org\/3\/datamodel\.html#object\.__init__"/);
  assert.ok(!pyHtml.includes('<strong>'), `unexpected <strong> inside href: ${pyHtml}`);

  const tildeHtml = renderMarkdown('[url](https://example.com/~user/a~b) and [del](https://example.com/~~foo~~)');
  assert.match(tildeHtml, /href="https:\/\/example\.com\/~user\/a~b"/);
  assert.match(tildeHtml, /href="https:\/\/example\.com\/~~foo~~"/);
  assert.ok(!tildeHtml.includes('<del>'), `unexpected <del> inside href: ${tildeHtml}`);

  const backtickHtml = renderMarkdown('[x](https://a.com/`foo`)');
  assert.ok(!backtickHtml.includes('href="https://a.com/<code'), `backtick injected code tag into href: ${backtickHtml}`);
  assert.ok(!backtickHtml.includes('class="md-inline-code")'), `attribute breakout detected: ${backtickHtml}`);

  // Link labels should still support inline formatting like bold & inline code
  const boldLabelHtml = renderMarkdown('[**Python** doc](https://docs.python.org/3/datamodel.html#object.__init__)');
  assert.match(boldLabelHtml, /<a href="https:\/\/docs\.python\.org\/3\/datamodel\.html#object\.__init__"[^>]*><strong>Python<\/strong> doc<\/a>/);

  const codeLabelHtml = renderMarkdown('[`__init__`](https://docs.python.org/3/datamodel.html#object.__init__)');
  assert.match(
    codeLabelHtml,
    /<a href="https:\/\/docs\.python\.org\/3\/datamodel\.html#object\.__init__"[^>]*><code class="md-inline-code">__init__<\/code><\/a>/,
  );
});

test('renderMarkdown: raw NUL placeholder markers cannot collide with internal placeholders', () => {
  const input = 'prefix \u0000CODE0\u0000 and `real_code`\n\n\u0000BLOCK0\u0000\n\n```js\nconst a = 1;\n```';
  const html = renderMarkdown(input);
  // Real code should only appear once each, not duplicated into the spoofed markers
  const codeMatches = html.match(/real_code/g) || [];
  assert.equal(codeMatches.length, 1, `placeholder collision duplicated inline code: ${html}`);
  const blockMatches = html.match(/const a = 1;/g) || [];
  assert.equal(blockMatches.length, 1, `placeholder collision duplicated code block: ${html}`);
  assert.ok(!html.includes('\u0000'), `raw NUL bytes should be stripped: ${html}`);
});

test('renderMarkdown: blocks javascript: URLs and escapes raw HTML XSS vectors', () => {
  const evilLink = renderMarkdown('[evil](javascript:alert(1))');
  assert.ok(!evilLink.includes('<a '), `javascript: link must not render <a>: ${evilLink}`);
  assert.ok(!evilLink.includes('href="javascript:'), `javascript: href must not appear: ${evilLink}`);

  const xssImg = renderMarkdown('<img src=x onerror=alert(1)>');
  assert.ok(!xssImg.includes('<img'), `raw <img> must be escaped: ${xssImg}`);
  assert.ok(xssImg.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('mergeTimelineNodesToGroup: handles empty array safely without throwing and merges nodes chronologically', () => {
  const empty = mergeTimelineNodesToGroup([]);
  assert.equal(empty.title, '');
  assert.equal(empty.summary, '');
  assert.equal(empty.originalPrompt, '');
  assert.deepEqual(empty.tags, []);
  assert.equal(empty.repo, 'general');
  assert.equal(empty.isoWeek, '');
  assert.equal(empty.anchorId, '');
  assert.equal(empty.time, '');

  const makeNode = (overrides) => ({
    id: 'n1',
    kind: 'human_ai',
    importance: 'major',
    repo: 'repo-a',
    agent: 'codex',
    mode: 'direct',
    isoWeek: '2026-W51',
    time: '2026-12-18 10:00:00',
    title: 'Step One',
    outlineText: 'Outline One',
    prompt: 'Do step 1',
    output: 'Done 1',
    promptChars: 9,
    outputChars: 6,
    duration: '1m',
    durationMin: 1,
    toolCalls: 1,
    orcaChildren: [],
    ...overrides,
  });

  const merged = mergeTimelineNodesToGroup([
    makeNode({ id: 'n2', time: '2026-12-18 11:00:00', title: 'Step Two', prompt: 'Do step 2', agent: 'antigravity', repo: 'repo-a' }),
    makeNode({ id: 'n1', time: '2026-12-18 09:00:00', title: 'Step One', prompt: 'Do step 1', agent: 'codex', mode: 'orca_coordinator', repo: 'repo-a' }),
  ]);

  assert.equal(merged.anchorId, 'n1');
  assert.equal(merged.repo, 'repo-a');
  assert.equal(merged.isoWeek, '2026-W51');
  assert.equal(merged.time, '2026-12-18 09:00');
  assert.ok(merged.title.includes('2步'));
  assert.ok(merged.originalPrompt.indexOf('Step One') < merged.originalPrompt.indexOf('Step Two'));
  assert.deepEqual(merged.tags.sort(), ['Antigravity', 'Codex', 'Orca']);

  const mixedRepo = mergeTimelineNodesToGroup([
    makeNode({ id: 'n1', repo: 'repo-a' }),
    makeNode({ id: 'n2', repo: 'repo-b' }),
  ]);
  assert.equal(mixedRepo.repo, 'general');
});

test('format utils: fmtSize, errMsg, and zero-denominator safe percentages', () => {
  assert.equal(typeof formatUtils.fmtSize, 'function');
  assert.equal(formatUtils.fmtSize(0), '0 B');
  assert.equal(formatUtils.fmtSize(512), '512 B');
  assert.equal(formatUtils.fmtSize(2048), '2.0 KB');
  assert.equal(formatUtils.fmtSize(2 * 1024 * 1024), '2.00 MB');

  assert.equal(typeof formatUtils.errMsg, 'function');
  assert.equal(formatUtils.errMsg(new Error('boom')), 'boom');
  assert.equal(formatUtils.errMsg('plain error'), 'plain error');

  assert.equal(typeof formatUtils.safePct, 'function');
  assert.equal(typeof formatUtils.safeComplementPct, 'function');
  assert.equal(typeof formatUtils.fmtInt, 'function');
  assert.equal(typeof formatUtils.fmtHoursFromMin, 'function');

  // 0 / 0 and non-zero / 0 must yield 0.0 for BOTH primary and complement (NEVER 100.0 or Infinity!)
  assert.equal(formatUtils.safePct(0, 0), '0.0');
  assert.equal(formatUtils.safePct(1, 0), '0.0');
  assert.equal(formatUtils.safeComplementPct(0, 0), '0.0');
  assert.equal(formatUtils.safePct(undefined, undefined), '0.0');
  assert.equal(formatUtils.safeComplementPct(undefined, undefined), '0.0');

  // Non-zero cases
  assert.equal(formatUtils.safePct(25, 100), '25.0');
  assert.equal(formatUtils.safeComplementPct(100, 25), '75.0');
  assert.equal(formatUtils.safeComplementPct(100, 25, 30), '45.0');
  assert.equal(formatUtils.fmtInt(undefined), '0');
  assert.equal(formatUtils.fmtInt(12345), (12345).toLocaleString());
  assert.equal(formatUtils.fmtHoursFromMin(undefined), '0.0');
  assert.equal(formatUtils.fmtHoursFromMin(90), '1.5');
});

test('attachmentAuthUrl: only attaches token for same-origin /api/attachments/ URLs', async () => {
  const { attachmentAuthUrl } = await import('../../web/src/api/client.ts');

  // Root deployment
  withBrowserGlobals({ origin: 'https://app.example.com', pathname: '/', token: 'tok_secret_abc' }, () => {
    // External domains MUST NEVER receive session token
    assert.equal(attachmentAuthUrl('https://evil.example/a.png'), 'https://evil.example/a.png');
    assert.equal(attachmentAuthUrl('https://evil.example/api/attachments/att_123'), 'https://evil.example/api/attachments/att_123');
    assert.equal(attachmentAuthUrl('//evil.example/api/attachments/att_123'), '//evil.example/api/attachments/att_123');

    // Non-attachment same-origin paths MUST NOT receive token
    assert.equal(attachmentAuthUrl('/api/overview'), '/api/overview');
    assert.equal(attachmentAuthUrl('https://app.example.com/public/logo.png'), 'https://app.example.com/public/logo.png');

    // Same-origin /api/attachments/ MUST attach token (and place token BEFORE #fragment)
    assert.equal(attachmentAuthUrl('/api/attachments/att_123'), '/api/attachments/att_123?token=tok_secret_abc');
    assert.equal(attachmentAuthUrl('/api/attachments/att_123?v=2'), '/api/attachments/att_123?v=2&token=tok_secret_abc');
    assert.equal(attachmentAuthUrl('/api/attachments/att_123#page=2'), '/api/attachments/att_123?token=tok_secret_abc#page=2');
    assert.equal(attachmentAuthUrl('/api/attachments/att_123?v=2#top'), '/api/attachments/att_123?v=2&token=tok_secret_abc#top');
    assert.equal(
      attachmentAuthUrl('https://app.example.com/api/attachments/att_123'),
      'https://app.example.com/api/attachments/att_123?token=tok_secret_abc',
    );
    assert.equal(
      attachmentAuthUrl('https://app.example.com/api/attachments/att_123#sec'),
      'https://app.example.com/api/attachments/att_123?token=tok_secret_abc#sec',
    );
  });

  // Subpath deployment (/ai-life/)
  withBrowserGlobals({ origin: 'https://app.example.com', pathname: '/ai-life/', token: 'tok_sub_456' }, () => {
    assert.equal(attachmentAuthUrl('https://evil.example/ai-life/api/attachments/att_1'), 'https://evil.example/ai-life/api/attachments/att_1');
    assert.equal(
      attachmentAuthUrl('/api/attachments/att_1'),
      '/ai-life/api/attachments/att_1?token=tok_sub_456',
    );
    assert.equal(
      attachmentAuthUrl('https://app.example.com/ai-life/api/attachments/att_1'),
      'https://app.example.com/ai-life/api/attachments/att_1?token=tok_sub_456',
    );
  });
});

test('client.ts: 401 unauthorized handler fires for non-login endpoints and clears token, but skips login endpoint', async () => {
  const { api, setUnauthorizedHandler, getStoredToken } = await import('../../web/src/api/client.ts');
  const prevFetch = globalThis.fetch;
  let unauthorizedCount = 0;

  try {
    await withBrowserGlobals({ origin: 'https://app.example.com', pathname: '/', token: 'tok_live_123' }, async () => {
      setUnauthorizedHandler(() => {
        unauthorizedCount += 1;
      });

      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Invalid credentials' }),
      });

      // Login endpoint returning 401 should NOT trigger session-expired unauthorizedHandler
      await assert.rejects(() => api.login({ username: 'u', password: 'bad' }), /Invalid credentials/);
      assert.equal(unauthorizedCount, 0);
      assert.equal(getStoredToken(), 'tok_live_123');

      // Protected endpoint returning 401 MUST clear token and trigger unauthorizedHandler
      await assert.rejects(() => api.getOverview(), /Invalid credentials/);
      assert.equal(unauthorizedCount, 1);
      assert.equal(getStoredToken(), '');
    });
  } finally {
    setUnauthorizedHandler(null);
    globalThis.fetch = prevFetch;
  }
});

test('client.ts: getPromptTags caches results and invalidates on admin tag mutations', async () => {
  const { api, invalidatePromptTagsCache } = await import('../../web/src/api/client.ts');
  const prevFetch = globalThis.fetch;
  let fetchCalls = 0;

  try {
    await withBrowserGlobals({ origin: 'https://app.example.com', pathname: '/', token: 'tok_admin_123' }, async () => {
      invalidatePromptTagsCache();
      globalThis.fetch = async (url, init) => {
        fetchCalls += 1;
        if (init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              item: { id: 't2', name: 'NewTag', groupType: 'scenario', enabled: true, sortOrder: 2, createdAt: '', updatedAt: '' },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [{ id: 't1', name: 'Tag1', groupType: 'scenario', enabled: true, sortOrder: 1, createdAt: '', updatedAt: '' }],
          }),
        };
      };

      const r1 = await api.getPromptTags(true);
      const r2 = await api.getPromptTags(true);
      assert.equal(r1.items.length, 1);
      assert.equal(r2.items.length, 1);
      assert.equal(fetchCalls, 1, 'second getPromptTags call should hit memory cache');

      // Admin mutation must invalidate cache
      await api.adminCreatePromptTag({ name: 'NewTag', groupType: 'scenario' });
      assert.equal(fetchCalls, 2);

      await api.getPromptTags(true);
      assert.equal(fetchCalls, 3, 'getPromptTags after mutation must refetch');
    });
  } finally {
    invalidatePromptTagsCache();
    globalThis.fetch = prevFetch;
  }
});

test('client.ts: stale 401 from an old session token does NOT kick out a newly logged-in session', async () => {
  const { api, setUnauthorizedHandler, getStoredToken, setStoredToken } = await import('../../web/src/api/client.ts');
  const prevFetch = globalThis.fetch;
  let unauthorizedCount = 0;

  try {
    await withBrowserGlobals({ origin: 'https://app.example.com', pathname: '/', token: 'tok_old_session' }, async () => {
      setUnauthorizedHandler(() => {
        unauthorizedCount += 1;
      });

      let resolveStaleFetch;
      globalThis.fetch = () =>
        new Promise((resolve) => {
          resolveStaleFetch = resolve;
        });

      // Start request under old session token
      const staleReq = api.getOverview();

      // User logs in with a brand new session token before the stale request resolves
      setStoredToken('tok_new_session');

      // Stale request returns 401
      resolveStaleFetch({
        ok: false,
        status: 401,
        json: async () => ({ error: 'Old session expired' }),
      });

      await assert.rejects(() => staleReq, /Old session expired/);
      assert.equal(unauthorizedCount, 0, 'stale 401 must not invoke unauthorizedHandler');
      assert.equal(getStoredToken(), 'tok_new_session', 'new session token must remain intact');
    });
  } finally {
    setUnauthorizedHandler(null);
    globalThis.fetch = prevFetch;
  }
});

test('client.ts: getPromptTags in-flight stale GET cannot pollute cache after invalidatePromptTagsCache()', async () => {
  const { api, invalidatePromptTagsCache } = await import('../../web/src/api/client.ts');
  const prevFetch = globalThis.fetch;

  try {
    await withBrowserGlobals({ origin: 'https://app.example.com', pathname: '/', token: 'tok_admin_999' }, async () => {
      invalidatePromptTagsCache();

      let resolveStaleGet;
      let fetchCalls = 0;
      globalThis.fetch = () => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return new Promise((resolve) => {
            resolveStaleGet = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            items: [{ id: 'fresh', name: 'FreshTag', groupType: 'scenario', enabled: true, sortOrder: 1, createdAt: '', updatedAt: '' }],
          }),
        });
      };

      // Start slow GET #1
      const p1 = api.getPromptTags(true);

      // Before GET #1 resolves, admin mutates tags -> cache invalidated
      invalidatePromptTagsCache();

      // Now stale GET #1 resolves with old data
      resolveStaleGet({
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ id: 'stale', name: 'StaleTag', groupType: 'scenario', enabled: true, sortOrder: 1, createdAt: '', updatedAt: '' }],
        }),
      });
      await p1;

      // Subsequent GET #2 MUST NOT receive stale cached data; it must hit fetch again
      const res2 = await api.getPromptTags(true);
      assert.equal(fetchCalls, 2, 'subsequent getPromptTags must refetch instead of returning polluted stale cache');
      assert.equal(res2.items[0]?.id, 'fresh');
    });
  } finally {
    invalidatePromptTagsCache();
    globalThis.fetch = prevFetch;
  }
});
