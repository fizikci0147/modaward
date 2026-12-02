import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, registerUser } from './helpers.js';
import { studioPrompt } from '../src/services/studio.js';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG = 'data:image/png;base64,' + PNG_B64;
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

describe('AI studio photos (Gemini)', () => {
  let t;
  let calls = [];
  let mode = 'ok';
  before(async () => {
    const fakeFetch = async (url, init) => {
      calls.push({ url, init });
      if (mode === 'ok') return json(200, { candidates: [{ content: { parts: [{ text: 'Here it is' }, { inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } }], usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 1290 } });
      if (mode === 'blocked') return json(200, { candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] });
      if (mode === 'notimage') return json(200, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.from('<svg/>').toString('base64') } }] } }] });
      if (mode === 'quota') return json(429, { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } });
      if (mode === 'down') throw new Error('ECONNRESET');
      return json(500, { error: { status: 'INTERNAL' } });
    };
    t = await startTestServer({ env: { GEMINI_API_KEY: 'g-test-key', STUDIO_DAILY_LIMIT: '3' }, overrides: { fetch: fakeFetch } });
  });
  after(() => t.close());

  const pro = async () => {
    const c = t.client();
    const { user } = await registerUser(c);
    t.deps.repos.users.setPlan(user.id, { plan: 'pro', status: 'active' });
    return c;
  };

  test('is advertised as a capability and gated to Pro', async () => {
    const free = t.client();
    await registerUser(free);
    assert.equal((await free.get('/api/auth/me')).json.capabilities.studio, true);
    assert.equal((await free.post('/api/photos/studio', { image: PNG })).status, 402);
    assert.equal((await t.client().post('/api/photos/studio', { image: PNG })).status, 401);
  });

  test('sends the photo and a product-shot prompt to Gemini and returns the image', async () => {
    mode = 'ok';
    calls = [];
    const c = await pro();
    const r = await c.post('/api/photos/studio', { image: PNG, type: 'shirt' });
    assert.equal(r.status, 200);
    assert.equal(r.json.image, PNG);
    assert.match(calls[0].url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash-image:generateContent$/);
    assert.equal(calls[0].init.headers['x-goog-api-key'], 'g-test-key');
    const body = JSON.parse(calls[0].init.body);
    assert.deepEqual(body.generationConfig.responseModalities, ['IMAGE']);
    const [img, text] = body.contents[0].parts;
    assert.equal(img.inline_data.mime_type, 'image/png');
    assert.equal(img.inline_data.data, PNG_B64);
    assert.match(text.text, /button-up shirt/);
    assert.match(text.text, /white/i);
  });

  test('maps provider failures to friendly errors and never leaks the key', async () => {
    for (const [m, status] of [['blocked', 422], ['notimage', 502], ['quota', 503], ['down', 503], ['fail', 503]]) {
      mode = m;
      const c = await pro();
      const r = await c.post('/api/photos/studio', { image: PNG });
      assert.equal(r.status, status, m);
      assert.ok(!r.text.includes('g-test-key'));
    }
  });

  test('rejects non-images before spending a call, and enforces the daily cap', async () => {
    mode = 'ok';
    calls = [];
    const c = await pro();
    assert.equal((await c.post('/api/photos/studio', { image: 'data:image/png;base64,' + Buffer.from('<script>').toString('base64') })).status, 400);
    assert.equal(calls.length, 0);
    for (let i = 0; i < 3; i++) assert.equal((await c.post('/api/photos/studio', { image: PNG })).status, 200);
    assert.equal((await c.post('/api/photos/studio', { image: PNG })).status, 429);
  });
});

test('the prompt keeps the piece exactly as it is and falls back to "garment" for unknown types', () => {
  const p = studioPrompt('nope');
  assert.match(p, /the garment in this photo/);
  assert.match(p, /exact same item/);
  assert.match(studioPrompt('jeans'), /\bjeans\b/);
});

test('without a key the capability is off and the endpoint explains itself', async () => {
  const t = await startTestServer();
  try {
    const c = t.client();
    const { user } = await registerUser(c);
    assert.equal((await c.get('/api/auth/me')).json.capabilities.studio, false);
    t.deps.repos.users.setPlan(user.id, { plan: 'pro', status: 'active' });
    assert.equal((await c.post('/api/photos/studio', { image: PNG })).status, 503);
  } finally {
    await t.close();
  }
});
