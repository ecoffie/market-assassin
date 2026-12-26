/**
 * Entity Lookup API
 *
 * GET /api/entity-lookup?uei=xxx
 * GET /api/entity-lookup?name=xxx&state=FL
 * GET /api/entity-lookup?naics=541512&certs=SDVOSB
 *
 * Returns SAM.gov registration data from `sam_entities` (Postgres only, no live SAM call). Rows are dated by `asOf`; a
 * miss is "not in the copy as of <date>"; an unreadable table is 503, never an empty result.
 */

import { NextRequest, NextResponse } from 'next/server';
import type { SAMEntity } from '@/lib/sam/entity-api';
import {
  lookupLocalEntitiesByCode, lookupLocalEntitiesByName, notInSamCopy, samCopyDate, type LocalEntityHit,
} from '@/lib/sam/entity-local-fallback';
import { resolveUei, ueiMessage } from '@/lib/sam/resolve-uei';
import { registrationPurposeReadiness } from '@/lib/sam/registration-purpose';

/** certs param → the label stored in sam_entities.certifications. */
const CERT_LABEL: Record<string, string> = { '8a': '8(a)', SDVOSB: 'SDVOSB', WOSB: 'WOSB', HUBZone: 'HUBZone' };

const certFlags = (e: SAMEntity) => ({ has8a: e.has8a, hasSDVOSB: e.hasSDVOSB, hasWOSB: e.hasWOSB, hasHUBZone: e.hasHUBZone });

const unreadable = (detail: string | null) =>
  NextResponse.json({ success: false, resolution: 'unavailable', error: ueiMessage({ resolution: 'unavailable', entity: null, asOf: null, detail }) }, { status: 503 });

type Found = { status: 'found'; hits: LocalEntityHit[] } | { status: 'absent' } | { status: 'unavailable'; detail: string };

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);

  const uei = searchParams.get('uei');
  const cageCode = searchParams.get('cage');
  const name = searchParams.get('name');
  const naics = searchParams.get('naics');
  const state = searchParams.get('state');
  const certs = searchParams.get('certs'); // 8a, SDVOSB, WOSB, HUBZone
  const limit = parseInt(searchParams.get('limit') || '25') || 25;
  const mode = searchParams.get('mode') || 'search'; // search, verify, teaming

  try {
    // Mode: verify - quick SAM status check
    if (mode === 'verify' && uei) {
      const r = await resolveUei(uei);
      if (r.resolution === 'unavailable') return unreadable(r.detail);
      if (r.resolution === 'malformed') return NextResponse.json({ success: false, resolution: 'malformed', error: ueiMessage(r) }, { status: 400 });
      const e = r.entity;
      return NextResponse.json({
        success: true,
        mode: 'verify',
        uei,
        asOf: r.asOf,
        // Absent from the copy is unknown, never `false`.
        ...(e ? {
          isRegistered: true,
          isActive: e.isActive,
          status: e.registrationStatus,
          expirationDate: e.registrationExpirationDate,
          registrationPurpose: registrationPurposeReadiness(e.purposeOfRegistrationCode, e.purposeOfRegistration),
        } : { isRegistered: null, isActive: null, status: 'Not in copy', notice: ueiMessage(r) }),
      });
    }

    // Mode: teaming - find potential partners
    if (mode === 'teaming' && naics) {
      if (certs && !CERT_LABEL[certs]) return NextResponse.json({ success: false, error: `certs must be one of ${Object.keys(CERT_LABEL).join(', ')}` }, { status: 400 });
      const found: Found = await lookupLocalEntitiesByCode({ naics, state: state || undefined, cert: certs ? CERT_LABEL[certs] : undefined }, Math.min(limit, 10));
      if (found.status === 'unavailable') return unreadable(found.detail);
      const partners = found.status === 'found' ? found.hits.map((h) => h.entity) : [];

      return NextResponse.json({
        success: true,
        mode: 'teaming',
        params: { naics, certs, state, limit },
        totalPartners: partners.length,
        partners: partners.map(p => ({
          uei: p.ueiSAM,
          cageCode: p.cageCode,
          name: p.legalBusinessName,
          dba: p.dbaName,
          state: p.physicalAddress?.stateOrProvince,
          city: p.physicalAddress?.city,
          status: p.registrationStatus,
          isActive: p.isActive,
          certifications: certFlags(p),
          naicsCodes: p.naicsList?.slice(0, 5).map(n => n.naicsCode) || []
        }))
      });
    }

    // Mode: search - find entities
    // Direct UEI lookup
    if (uei) {
      const resolved = await resolveUei(uei);

      if (resolved.resolution === 'malformed') {
        return NextResponse.json({
          success: false, resolution: 'malformed',
          error: ueiMessage(resolved), detail: resolved.detail,
        }, { status: 400 });
      }
      // 503, NOT 404 — we failed to look, which is not the same as looking and finding nothing.
      // A 404 here is what told users their company was not registered.
      if (resolved.resolution === 'unavailable') {
        return unreadable(resolved.detail);
      }
      if (resolved.resolution === 'not_found' || !resolved.entity) {
        return NextResponse.json({
          success: false, resolution: 'not_found', asOf: resolved.asOf,
          error: ueiMessage(resolved),
        }, { status: 404 });
      }

      const entity = resolved.entity;

      return NextResponse.json({
        success: true,
        mode: 'detail',
        resolution: 'found',
        // The record's own date, so the UI can say "as of <date>".
        asOf: resolved.asOf,
        entity: {
          uei: entity.ueiSAM,
          cageCode: entity.cageCode,
          name: entity.legalBusinessName,
          dba: entity.dbaName,
          status: entity.registrationStatus,
          isActive: entity.isActive,
          expirationDate: entity.registrationExpirationDate,
          entityStructure: entity.entityStructure,
          // SAM purpose of registration: Z1 (assistance only) carries a `warning`; absent → 'unknown'.
          registrationPurpose: registrationPurposeReadiness(entity.purposeOfRegistrationCode, entity.purposeOfRegistration),
          address: {
            street: [entity.physicalAddress?.addressLine1, entity.physicalAddress?.addressLine2].filter(Boolean).join(', '),
            city: entity.physicalAddress?.city,
            state: entity.physicalAddress?.stateOrProvince,
            zip: entity.physicalAddress?.zipCode,
            country: entity.physicalAddress?.countryCode
          },
          certifications: certFlags(entity),
          naicsCodes: entity.naicsList?.map(n => ({
            code: n.naicsCode,
            description: n.naicsDescription,
            isPrimary: n.isPrimary
          })) || [],
          pscCodes: entity.pscList?.map(p => ({
            code: p.pscCode,
            description: p.pscDescription
          })) || [],
          contacts: entity.pointsOfContact?.slice(0, 3).map(c => ({
            name: c.name,
            title: c.title,
            phone: c.phone,
            email: c.email,
            type: c.type
          })) || []
        }
      });
    }

    // Search by name or other criteria
    if (!name && !naics && !cageCode) {
      return NextResponse.json({
        success: false,
        error: 'At least one search parameter is required (uei, name, naics, or cage)'
      }, { status: 400 });
    }

    // A name searches legal and DBA names; otherwise by NAICS and/or CAGE among active registrations.
    const result: Found = name
      ? await lookupLocalEntitiesByName(name, limit, state || undefined)
      : await lookupLocalEntitiesByCode({ naics: naics || undefined, cage: cageCode || undefined, state: state || undefined }, limit);
    if (result.status === 'unavailable') return unreadable(result.detail);
    const hits = (result.status === 'found' ? result.hits : [])
      // A name search keeps every filter the caller gave (it used to be one SAM query).
      .filter(({ entity: e }) => !name || (e.isActive
        && (!naics || !!e.naicsList?.some((n) => n.naicsCode === naics))
        && (!cageCode || e.cageCode === cageCode.toUpperCase())));

    return NextResponse.json({
      success: true,
      mode: 'search',
      params: { name, naics, state, limit },
      returned: hits.length,
      ...(result.status === 'found' ? {} : { notice: notInSamCopy(await samCopyDate()) }),
      entities: hits.map(({ entity: e, asOf }) => ({
        asOf,
        uei: e.ueiSAM,
        cageCode: e.cageCode,
        name: e.legalBusinessName,
        dba: e.dbaName,
        state: e.physicalAddress?.stateOrProvince,
        city: e.physicalAddress?.city,
        status: e.registrationStatus,
        isActive: e.isActive,
        expirationDate: e.registrationExpirationDate,
        certifications: certFlags(e),
        primaryNaics: e.naicsList?.find(n => n.isPrimary)?.naicsCode || e.naicsList?.[0]?.naicsCode
      }))
    });

  } catch (error) {
    console.error('[Entity Lookup Error]', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to lookup entity'
    }, { status: 500 });
  }
}
