import type { Env } from './types';
import { HttpError } from './http';

/** Parts a deployment can switch off with FEATURES_OFF, such as "ai,gmail". Everything is on by default. */
const FEATURES = {
  ai: 'Log Updates isn’t available here.',
  gmail: 'Email isn’t available here.',
};
export type Feature = keyof typeof FEATURES;

/** What’s switched off here. The web app hides these. */
export function featuresOff(env: Env): Feature[] {
  const off = (env.FEATURES_OFF ?? '').toLowerCase().split(/[\s,]+/);
  return (Object.keys(FEATURES) as Feature[]).filter((f) => off.includes(f));
}

export function requireFeature(env: Env, feature: Feature): void {
  if (featuresOff(env).includes(feature)) throw new HttpError(403, FEATURES[feature], 'feature_off');
}
