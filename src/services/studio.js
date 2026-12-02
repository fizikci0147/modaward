/**
 * "Studio photo": turn a person's own snapshot of a garment (on the bed, on a hanger, on the floor) into a clean
 * catalogue-style product image of that same piece: front view, pressed, on plain white, soft even light. This is a
 * generative image-editing model (Google Gemini image), unlike the in-browser cut-out and studio finish, which only
 * separate and tidy the original pixels. Optional: enabled by GEMINI_API_KEY. Pro (or FREE_AI) only, capped per day.
 *
 * Privacy: the photo is sent to Google for this one request and is not stored by us until the person saves the piece.
 * On a paid Gemini API key Google does not use prompts or images to improve its products (the free tier may).
 */
import { decodeDataUrl, sniffImage } from './images.js';
import { HttpError, unavailable } from '../util/errors.js';
import { TYPES } from '../shared/taxonomy.js';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_OUT_BYTES = 3 * 1024 * 1024;

export function studioPrompt(type) {
  const kind = TYPES[type]?.label.toLowerCase() || 'garment';
  return [
    `Create a professional e-commerce product photo of the ${kind} in this photo.`,
    'It must be the exact same item: keep its colour, fabric texture, pattern or print, logos, labels, buttons, pockets, collar, cuffs, seams and length exactly as they are. Do not redesign, restyle or add anything.',
    'Show only this one item, front view, centred, the whole item in frame with a small margin, as if on an invisible mannequin (ghost mannequin) or neatly laid flat. Garments should look freshly pressed with natural drape, without wrinkles or creases.',
    'Remove everything else: no person, hands, hanger, bed, floor, furniture, other clothes or props.',
    'Pure white seamless background (#FFFFFF), soft even studio lighting, a very soft natural shadow, sharp focus, true-to-life colour.'
  ].join(' ');
}

/**
 * @param {import('../config.js').Config} config
 * @param {ReturnType<import('./usage.js').createUsage>} usage
 * @param {{warn:Function}} log
 * @param {typeof fetch} [doFetch]
 */
export function createStudioService(config, usage, log, doFetch = globalThis.fetch) {
  const { apiKey, model, dailyLimitPerUser, dailyLimitGlobal } = config.studio;
  if (!apiKey) return null;
  const busy = () => unavailable('Studio photos are temporarily unavailable. Your own photo still works.');
  return {
    model,
    /** @returns {Promise<string>} the studio image as a data URL (PNG, JPEG or WebP) */
    async render(user, imageDataUrl, { type } = {}) {
      const { data, info } = decodeDataUrl(imageDataUrl);
      usage.reserve(user.id, 'studio', { perUser: dailyLimitPerUser, global: dailyLimitGlobal });
      const body = {
        contents: [{ role: 'user', parts: [{ inline_data: { mime_type: `image/${info.ext === 'jpg' ? 'jpeg' : info.ext}`, data: data.toString('base64') } }, { text: studioPrompt(type) }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '3:4' } }
      };
      let res;
      try {
        res = await doFetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(60_000)
        });
      } catch (e) {
        log.warn('studio.network', { message: e.message });
        throw busy();
      }
      let json = null;
      try {
        json = await res.json();
      } catch {
        /* non-JSON body */
      }
      if (!res.ok) {
        log.warn('studio.rejected', { status: res.status, detail: json?.error?.status || '' });
        if (res.status === 400 && /image/i.test(json?.error?.message || '')) throw new HttpError(422, 'studio_failed', 'We could not make a studio photo from that picture. Try a clearer photo of the piece.');
        throw busy();
      }
      const cand = json?.candidates?.[0];
      const part = cand?.content?.parts?.find((p) => (p.inlineData || p.inline_data)?.data);
      if (!part) {
        log.warn('studio.no_image', { finish: cand?.finishReason || json?.promptFeedback?.blockReason || 'none' });
        throw new HttpError(422, 'studio_failed', 'We could not make a studio photo from that picture. Try a clearer photo of the piece.');
      }
      const out = Buffer.from((part.inlineData || part.inline_data).data, 'base64');
      const got = sniffImage(out);
      if (!got || !['png', 'jpg', 'webp'].includes(got.ext) || out.length > MAX_OUT_BYTES) throw new HttpError(502, 'studio_failed', 'The studio photo came back in an unexpected format.');
      usage.record(user.id, 'studio', { input: Number(json.usageMetadata?.promptTokenCount) || 0, output: Number(json.usageMetadata?.candidatesTokenCount) || 0 });
      const mime = got.ext === 'png' ? 'png' : got.ext === 'webp' ? 'webp' : 'jpeg';
      return `data:image/${mime};base64,${out.toString('base64')}`;
    }
  };
}
