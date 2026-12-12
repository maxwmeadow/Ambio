-- The provider's customer for a subscription (Paddle's ctm_…), for its manage page.
alter table "subscription" add column "customerRef" text;
