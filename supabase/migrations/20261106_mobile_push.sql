-- Mindy iOS/Android app push notifications.
-- NOT APPLIED. Apply only with approval: `npm run migrate -- --go --only 20261106_mobile_push.sql`.
-- Rollback: supabase/rollbacks/20261106_mobile_push.down.sql

create table if not exists mobile_push_tokens (
  id            bigserial primary key,
  user_email    text not null,
  token         text not null unique,
  platform      text not null check (platform in ('ios', 'android')),
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  disabled_at   timestamptz,
  disabled_reason text
);
create index if not exists mobile_push_tokens_email_idx
  on mobile_push_tokens (user_email) where disabled_at is null;

-- One push per user per day per type. The row is the CLAIM (inserted before sending),
-- so a re-run of the cron can never double-notify.
create table if not exists mobile_push_log (
  id          bigserial primary key,
  user_email  text not null,
  push_date   date not null,
  push_type   text not null,
  status      text not null default 'claimed',   -- claimed | sent | failed | no_device
  sent_count  int not null default 0,
  error       text,
  created_at  timestamptz not null default now(),
  unique (user_email, push_date, push_type)
);

-- Service-role only. Device tokens and push history are never readable or writable from the browser:
-- RLS forced (no policies = no rows for anyone but the service role) and table grants revoked.
alter table mobile_push_tokens enable row level security;
alter table mobile_push_tokens force row level security;
alter table mobile_push_log enable row level security;
alter table mobile_push_log force row level security;

revoke all on mobile_push_tokens from public;
revoke all on mobile_push_tokens from anon;
revoke all on mobile_push_tokens from authenticated;
revoke all on mobile_push_log from public;
revoke all on mobile_push_log from anon;
revoke all on mobile_push_log from authenticated;
revoke all on sequence mobile_push_tokens_id_seq from public, anon, authenticated;
revoke all on sequence mobile_push_log_id_seq from public, anon, authenticated;
