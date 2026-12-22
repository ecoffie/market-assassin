#!/bin/bash
# =============================================================================
# BRIEFING SYSTEM QA/QC TEST SCRIPT
# =============================================================================
#
# Run this script before and after deploying briefing system changes.
# Tests the following:
# 1. Recent briefing deliveries (briefing_log)
# 2. Recent daily alerts (alert_log), as the control
#
# Usage:
#   ./tests/test-briefing-system.sh local   # Test local dev
#   ./tests/test-briefing-system.sh prod    # Test production
#
# =============================================================================

set -e

ENV="${1:-local}"
PASSWORD="$ADMIN_PASSWORD"
TEST_EMAIL="eric@govcongiants.com"

if [ "$ENV" == "prod" ]; then
  BASE_URL="https://tools.govcongiants.org"
else
  BASE_URL="http://localhost:3000"
fi

echo "=========================================="
echo "BRIEFING SYSTEM QA/QC TESTS"
echo "Environment: $ENV"
echo "Base URL: $BASE_URL"
echo "=========================================="
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

pass() {
  echo -e "${GREEN}✓ PASS${NC}: $1"
}

fail() {
  echo -e "${RED}✗ FAIL${NC}: $1"
}

warn() {
  echo -e "${YELLOW}⚠ WARN${NC}: $1"
}

# =============================================================================
# TEST 1: Check briefing_log for recent deliveries
# =============================================================================
echo "TEST 1: Briefing Delivery Status"
echo "--------------------------------"

# Query Supabase for recent briefing logs
SUPABASE_KEY="${SUPABASE_SERVICE_ROLE_KEY:?SUPABASE_SERVICE_ROLE_KEY env var is required}"

BRIEFING_LOGS=$(curl -s "https://krpyelfrbicmvsmwovti.supabase.co/rest/v1/briefing_log?select=delivery_status,created_at&order=created_at.desc&limit=20" \
  -H "apikey: ${SUPABASE_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_KEY}" 2>/dev/null)

SENT_COUNT=$(echo "$BRIEFING_LOGS" | grep -o '"delivery_status":"sent"' | wc -l | tr -d ' ')
FAILED_COUNT=$(echo "$BRIEFING_LOGS" | grep -o '"delivery_status":"failed"' | wc -l | tr -d ' ')
PENDING_COUNT=$(echo "$BRIEFING_LOGS" | grep -o '"delivery_status":"pending"' | wc -l | tr -d ' ')

echo "   Recent briefing_log entries:"
echo "   - Sent: $SENT_COUNT"
echo "   - Failed: $FAILED_COUNT"
echo "   - Pending: $PENDING_COUNT"

if [ "$SENT_COUNT" -gt 0 ]; then
  pass "Briefings are being delivered"
else
  warn "No recent successful deliveries"
fi

if [ "$FAILED_COUNT" -gt 5 ]; then
  warn "High failure count ($FAILED_COUNT) - check logs"
fi

echo ""

# =============================================================================
# TEST 2: Check daily-alerts (control group - known working)
# =============================================================================
echo "TEST 2: Daily Alerts (Control)"
echo "--------------------------------"

ALERT_LOGS=$(curl -s "https://krpyelfrbicmvsmwovti.supabase.co/rest/v1/alert_log?select=delivery_status,created_at&order=created_at.desc&limit=20" \
  -H "apikey: ${SUPABASE_KEY}" \
  -H "Authorization: Bearer ${SUPABASE_KEY}" 2>/dev/null)

ALERT_SENT=$(echo "$ALERT_LOGS" | grep -o '"delivery_status":"sent"' | wc -l | tr -d ' ')

if [ "$ALERT_SENT" -gt 5 ]; then
  pass "Daily alerts working ($ALERT_SENT recent sends)"
else
  warn "Daily alerts may be slow (only $ALERT_SENT recent sends)"
fi

echo ""

echo "=========================================="
echo "QA/QC TESTS COMPLETE"
echo "=========================================="
echo ""
echo "Next steps:"
echo "1. If all tests pass, open a PR. Production deploys when it merges to main. Do not run vercel --prod."
echo "2. Monitor first cron run in Vercel logs"
echo "3. Check briefing_log 30 min after deployment"
echo ""
