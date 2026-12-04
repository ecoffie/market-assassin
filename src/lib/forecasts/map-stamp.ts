/**
 * Map coordinates for an agency_forecasts row: the ONE definition shared by the write-time
 * path (api/cron/sync-forecasts) and the one-time drain (scripts/backfill-forecast-latlng.ts).
 *
 * Same resolvePinCoord() chain the SAM opportunities layer uses, so a forecast pin lands where the
 * geocoder would draw it. Navy installation shorthand in the state column ("ONR HQ") is resolved
 * through the gazetteer first. A row with no resolvable place gets null coordinates and does not
 * pin, never a guessed coordinate (src/lib/forecasts/map-coverage.ts).
 *
 * The jitter seed is the row's external_id on BOTH paths. The drain used to seed with the database
 * id, which a new row does not have yet at write time, so the same forecast landed in two slightly
 * different places depending on which path stamped it last.
 */
import { resolvePinCoord } from '@/lib/opportunities/map-data';
import { resolveNavyPlace } from '@/lib/forecasts/navy-installations';
import { cleanForecastState } from '@/lib/forecasts/normalize-row';

export interface ForecastPlaceFields {
  external_id?: unknown;
  title?: unknown;
  pop_city?: unknown;
  pop_state?: unknown;
  pop_zip?: unknown;
  pop_country?: unknown;
}

export interface ForecastMapCoords {
  map_lat: number | null;
  map_lng: number | null;
  map_loc_source: 'city' | 'state' | null;
}

const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

/** Coordinates for one row; all three fields null when the row has no resolvable place. */
export function forecastMapCoords(row: ForecastPlaceFields): ForecastMapCoords {
  const rawState = str(row.pop_state);
  const navy = resolveNavyPlace(rawState);
  const shorthand = navy && (navy.state || navy.city) ? navy : undefined;
  const g = resolvePinCoord({
    notice_id: str(row.external_id) ?? '',
    title: str(row.title),
    pop_city: shorthand?.city ?? str(row.pop_city),
    pop_state: shorthand?.state ?? cleanForecastState(rawState),
    pop_zip: str(row.pop_zip),
    pop_country: str(row.pop_country),
  });
  if (!g) return { map_lat: null, map_lng: null, map_loc_source: null };
  return { map_lat: g.lat, map_lng: g.lng, map_loc_source: g.city && g.city.trim() ? 'city' : 'state' };
}

/**
 * Stamp every row in place and return how many got a coordinate. EVERY row gets all three keys
 * (null when unresolvable), so an upsert batch never mixes rows with and without the map columns:
 * supabase-js sends the union of keys, and a row missing a key would be written NULL silently.
 */
export function stampForecastMapCoords<T extends ForecastPlaceFields>(rows: T[]): number {
  let pinned = 0;
  for (const r of rows) {
    const c = forecastMapCoords(r);
    Object.assign(r, c);
    if (c.map_lat != null) pinned++;
  }
  return pinned;
}

const PLACE_FIELDS = ['pop_city', 'pop_state', 'pop_zip', 'pop_country'] as const;

/**
 * For an UPDATE patch: when the patch changes any place field, the coordinates to write with it,
 * computed from the held row with the patch applied. A patch that leaves the place alone returns
 * {} so the update never touches the map columns (no needless rewrite, no clobbering a pin).
 */
export function forecastMapPatch(
  held: ForecastPlaceFields | undefined,
  patch: Record<string, unknown>,
  externalId: string,
): Partial<ForecastMapCoords> {
  if (!PLACE_FIELDS.some((f) => f in patch)) return {};
  return forecastMapCoords({ ...(held ?? {}), ...patch, external_id: externalId });
}
