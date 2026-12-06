'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';

export default function RecompeteLockedPage() {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [hasAccess, setHasAccess] = useState(false);
  const [accessEmail, setAccessEmail] = useState('');

  // Check for cached access on mount
  useEffect(() => {
    const cached = localStorage.getItem('recompeteAccess');
    if (cached) {
      try {
        const data = JSON.parse(cached);
        // Only an email-verified entry counts. The retired shared-password unlock cached
        // { hasAccess, expiresAt } with no email; those entries no longer open the tool.
        if (data.hasAccess && data.expiresAt > Date.now() && typeof data.email === 'string' && data.email.includes('@')) {
          setHasAccess(true);
          setAccessEmail(data.email);
        } else {
          localStorage.removeItem('recompeteAccess');
        }
      } catch {
        // Invalid cache, ignore
      }
    }
  }, []);

  // Listen for logout postMessage from iframe
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'recompete-logout') {
        handleLogout();
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  const handleLogout = () => {
    localStorage.removeItem('recompeteAccess');
    setHasAccess(false);
    setAccessEmail('');
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const response = await fetch('/api/verify-recompete-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      const data = await response.json();

      if (data.success) {
        // Cache access for 30 days
        localStorage.setItem('recompeteAccess', JSON.stringify({
          hasAccess: true,
          email: email.toLowerCase(),
          expiresAt: Date.now() + (30 * 24 * 60 * 60 * 1000),
        }));
        setHasAccess(true);
      } else {
        setError(data.error || 'No access found for this email');
      }
    } catch {
      setError('Failed to verify access');
    } finally {
      setLoading(false);
    }
  };

  // If has access, show the tool
  if (hasAccess) {
    const iframeSrc = accessEmail
      ? `/recompete.html?email=${encodeURIComponent(accessEmail)}`
      : '/recompete.html';
    return (
      <div className="w-screen h-screen">
        <iframe
          src={iframeSrc}
          className="w-full h-full border-0"
          title="Recompete Tracker"
        />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-5 bg-(--mp-wash)">
      <div className="bg-white rounded-lg p-10 max-w-lg text-center">
        <div className="text-6xl mb-5">📋</div>
        <h2 className="text-(--mp-ink) mb-3 text-3xl font-bold font-(family-name:--mp-font-serif)">
          Recompete Tracker
        </h2>
        <p className="text-(--mp-muted) mb-6 text-base leading-relaxed">
          Track expiring federal contracts and identify recompete opportunities before they hit the market.
        </p>

        {/* Already have access? - MOVED TO TOP */}
        <div className="mb-8 pb-6 border-b border-(--mp-hair)">
          <p className="text-(--mp-muted) text-sm mb-4 font-medium">Already have access?</p>

            <form onSubmit={handleEmailSubmit} className="flex gap-2">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your email"
                style={{ color: 'var(--mp-ink)', backgroundColor: 'var(--mp-surface)' }}
                className="flex-1 px-4 py-3 border border-(--mp-line) rounded-lg"
              />
              <button
                type="submit"
                disabled={loading || !email}
                className="px-6 py-3 bg-(--mp-wash) hover:bg-(--mp-wash) text-(--mp-ink) rounded-lg font-semibold disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {loading ? '...' : 'Verify'}
              </button>
            </form>

          {error && (
            <p className="text-(--mp-crit) text-sm mt-3">{error}</p>
          )}
        </div>

        <div className="bg-(--mp-wash) border border-(--mp-line) rounded-lg p-5 mb-8 text-left">
          <h3 className="text-(--mp-navy) mt-0 mb-3 font-semibold">What&apos;s Included:</h3>
          <ul className="text-(--mp-body) m-0 pl-5 leading-loose text-sm">
            <li><strong>6,900+</strong> expiring contracts</li>
            <li><strong>36</strong> federal agencies</li>
            <li><strong>435</strong> NAICS codes</li>
            <li>Filter by agency, NAICS, prime contractor</li>
            <li>Contract value filtering</li>
            <li>Lifetime access</li>
          </ul>
        </div>

        <a
          href="/pricing"
          className="inline-block bg-(--mp-navy) hover:bg-(--mp-navy-hover) text-white py-4 px-8 rounded-lg font-bold text-lg mb-4 transition-colors"
        >
          See Mindy Plans
        </a>

        <p className="text-(--mp-muted) text-xs mt-6">
          <Link href="/" className="text-(--mp-navy) hover:underline">
            ← Back to Home
          </Link>
        </p>
      </div>
    </div>
  );
}
