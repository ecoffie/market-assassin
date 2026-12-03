import type { Metadata } from 'next';
import LiveDemo from './LiveDemo';

export const metadata: Metadata = {
  title: 'Try Mindy live — see real federal contracts for what you sell',
  description:
    'Type what you sell and see real federal opportunities on the live map: open now, coming back and coming soon. Just a work email, no password or card.',
  alternates: { canonical: '/live-demo' },
};

export default function LiveDemoPage() {
  return <LiveDemo />;
}
