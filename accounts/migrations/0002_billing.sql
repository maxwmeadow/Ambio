-- Plans and usage belong to organizations; every user has a personal one.

-- One row per subscription at a payment provider (Apple, Paddle, later Google).
-- `providerRef` is the provider's id for the subscription (Apple's
-- originalTransactionId, Paddle's subscription id). `signedAt` is when the
-- provider stated what this row holds, so older news never overrides newer.
create table "subscription" (
  "id" text not null primary key,
  "organizationId" text not null references "organization" ("id") on delete cascade,
  "provider" text not null,
  "providerRef" text not null,
  "product" text not null,
  "plan" text not null,
  "periodEnd" integer not null,
  "revoked" integer not null default 0,
  "signedAt" integer not null,
  "environment" text,
  "updatedAt" integer not null,
  unique ("provider", "providerRef")
);
create index "subscription_organizationId_idx" on "subscription" ("organizationId");

-- The App Store's appAccountToken for an organization, so Apple's notifications find it.
create table "app_account_token" (
  "token" text not null primary key,
  "organizationId" text not null references "organization" ("id") on delete cascade
);

-- Hosted relay use per organization and calendar month (UTC, "2026-12").
create table "usage" (
  "organizationId" text not null references "organization" ("id") on delete cascade,
  "period" text not null,
  "relayBytes" integer not null default 0,
  primary key ("organizationId", "period")
);

-- Accounts an admin stopped (abuse); they keep signing in but get no hosted service.
create table "blocked" (
  "organizationId" text not null primary key references "organization" ("id") on delete cascade,
  "reason" text,
  "at" integer not null
);

-- Tests only (TEST_MODE): sign-in codes land here instead of in an inbox.
create table "test_outbox" ("email" text not null primary key, "otp" text not null);
