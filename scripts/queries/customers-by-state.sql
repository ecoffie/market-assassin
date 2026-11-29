-- @title  Paying customers by state
-- @about  Distinct emails with a completed one-time purchase (purchases_canonical) by profile HQ state (user_identity_profile.hq_state). No profile or no state = "unknown", never dropped. Subscriptions are not in this pack (they key on Stripe customer, not email). Directional only; never publish.
WITH buyers AS (
  SELECT DISTINCT lower(user_email) AS email
  FROM purchases_canonical
  WHERE status = 'completed' AND user_email IS NOT NULL AND user_email <> ''
)
SELECT COALESCE(NULLIF(upper(trim(p.hq_state)), ''), 'unknown') AS state, count(*) AS customers
FROM buyers b
LEFT JOIN user_identity_profile p ON lower(p.user_email) = b.email
GROUP BY 1
ORDER BY customers DESC, state
