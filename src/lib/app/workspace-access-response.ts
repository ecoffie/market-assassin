import { NextResponse } from 'next/server';
import { WorkspaceAccessUnknownError } from './workspace';

/** The answer when workspace access could not be checked: 503, never personal-only data or a confident zero. */
export function accessUnknownResponse(): NextResponse {
  return NextResponse.json(
    { success: false, error: 'access_check_unavailable', message: "We couldn't check access right now. Please try again." },
    { status: 503 },
  );
}

/** Wraps a route handler: a WorkspaceAccessUnknownError anywhere inside becomes the 503 above; anything else rethrows. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withAccessCheck<A extends any[], R extends Response | undefined>(handler: (...args: A) => Promise<R>): (...args: A) => Promise<R | NextResponse> {
  return async (...args: A) => {
    try {
      return await handler(...args);
    } catch (e) {
      if (e instanceof WorkspaceAccessUnknownError) return accessUnknownResponse();
      throw e;
    }
  };
}
