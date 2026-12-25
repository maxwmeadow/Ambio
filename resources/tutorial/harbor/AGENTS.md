# Working on Harbor

- Money is whole cents everywhere. Use `src/shared/money.ts`; never add up
  dollars.
- Only `src/storage` talks to Postgres and Redis.
- Charge the card before saving the order, and send the receipt last.
