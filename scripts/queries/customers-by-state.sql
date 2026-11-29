-- @title  Paying customers by state (one-time purchasers and active subscribers, separately)
-- @about  Two SEPARATE counts per profile HQ state (user_identity_profile.hq_state), never merged: distinct emails with a completed one-time purchase (purchases_canonical), and distinct active subscribers (stripe_subscriptions in the paying statuses customer-health uses → stripe_customers.email). No profile/state = "unknown"; a subscription whose Stripe customer has no email = its own row. Metrics-excluded staff accounts are NOT removed here. Directional only; never publish.
WITH st AS (
  SELECT lower(trim(user_email)) AS e, COALESCE(NULLIF(upper(trim(hq_state)), ''), 'unknown') AS state
  FROM user_identity_profile
), buyers AS (
  SELECT DISTINCT lower(trim(user_email)) AS e
  FROM purchases_canonical
  WHERE status = 'completed' AND NULLIF(trim(user_email), '') IS NOT NULL
), subs AS (
  SELECT DISTINCT COALESCE(NULLIF(lower(trim(c.email)), ''), 'no-email:' || s.customer_id) AS e
  FROM stripe_subscriptions s
  LEFT JOIN stripe_customers c ON c.id = s.customer_id
  WHERE s.status IN ('active', 'trialing', 'past_due', 'unpaid')
), tallied AS (
  SELECT 'purchaser' AS kind, COALESCE(st.state, 'unknown') AS state FROM buyers b LEFT JOIN st ON st.e = b.e
  UNION ALL
  SELECT 'subscriber', CASE WHEN s.e LIKE 'no-email:%' THEN 'no email on Stripe customer' ELSE COALESCE(st.state, 'unknown') END
  FROM subs s LEFT JOIN st ON st.e = s.e
)
SELECT state,
       count(*) FILTER (WHERE kind = 'purchaser')  AS one_time_purchasers,
       count(*) FILTER (WHERE kind = 'subscriber') AS active_subscribers
FROM tallied
GROUP BY state
ORDER BY (count(*) FILTER (WHERE kind = 'purchaser') + count(*) FILTER (WHERE kind = 'subscriber')) DESC, state
