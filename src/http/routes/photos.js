import { Router } from 'express';
import { requireUser, rateLimit } from '../middleware.js';
import { object, string, optional } from '../../util/validate.js';
import { entitlements } from '../../services/plans.js';
import { paymentRequired, unavailable } from '../../util/errors.js';

const schema = object({ image: string({ min: 20, max: 5_000_000, trim: false }) });
const studioSchema = object({ image: string({ min: 20, max: 5_000_000, trim: false }), type: optional(string({ max: 40 })) });

export function photoRoutes({ config, cutoutService, studioService }) {
  const r = Router();
  r.use('/photos', requireUser);
  const limit = rateLimit({ windowMs: 60_000, max: 12, key: (req) => req.user.id });
  r.post('/photos/cutout', limit, async (req, res) => {
    if (!entitlements(req.user, config).photoTagging) throw paymentRequired('High-accuracy background removal is a Pro feature.', { feature: 'pro' });
    if (!cutoutService) throw unavailable('High-accuracy background removal is not switched on for this site.');
    res.json({ image: await cutoutService.remove(req.user, schema(req.body).image) });
  });
  // AI studio photo: a clean, catalogue-style image of the same piece (generative, so slower and capped harder)
  const studioLimit = rateLimit({ windowMs: 60_000, max: 6, key: (req) => req.user.id });
  r.post('/photos/studio', studioLimit, async (req, res) => {
    if (!entitlements(req.user, config).photoTagging) throw paymentRequired('Studio photos are a Pro feature.', { feature: 'pro' });
    if (!studioService) throw unavailable('Studio photos are not switched on for this site.');
    const { image, type } = studioSchema(req.body);
    res.json({ image: await studioService.render(req.user, image, { type }) });
  });
  return r;
}
