import { notFound } from 'next/navigation';
import { previewSignInPageEnabled } from '@/lib/mindy/preview-signin';
import PreviewLinkClient from './PreviewLinkClient';

// Read the environment on every request, never at build time.
export const dynamic = 'force-dynamic';

/** Finishes an emailed sign-in on a Vercel preview (src/lib/mindy/preview-signin.ts). Anywhere else: 404. */
export default function PreviewLinkPage() {
  if (!previewSignInPageEnabled()) notFound();
  return <PreviewLinkClient />;
}
