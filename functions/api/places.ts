import type { Data, Env } from '../../lib/types';
import { HttpError, json } from '../../lib/http';
import { requireUser } from '../../lib/session';
import { searchPlaces } from '../../lib/geo';

// GET /api/places?q=…  → places matching an address or name, from OpenStreetMap.
export const onRequestGet: PagesFunction<Env, string, Data> = async ({ request, env, data }) => {
  requireUser(data.user);
  const q = (new URL(request.url).searchParams.get('q') ?? '').trim().slice(0, 300);
  if (q.length < 3) throw new HttpError(400, 'Type a bit more of the address.');
  const places = await searchPlaces(env, q).catch((e: Error) => {
    throw new HttpError(502, `Couldn’t search OpenStreetMap: ${e.message}`);
  });
  if (!places) throw new HttpError(429, 'Map search is busy. Try again in a moment.');
  return json({ places });
};
