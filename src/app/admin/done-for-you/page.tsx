/**
 * Admin: done-for-you test tools. Internal testing only: hidden (linked from nowhere), noindex, admin password.
 */
import type { Metadata } from 'next';
import DoneForYouClient from './client';

export const metadata: Metadata = {
  title: 'Done-for-you tools (internal)',
  robots: { index: false, follow: false, nocache: true },
};

export default function DoneForYouPage() {
  return <DoneForYouClient />;
}
