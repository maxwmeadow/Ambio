# Harbor

Order ahead at your local coffee shop. Customers browse the menu, build a
cart, pay with a card and get an email receipt when their order is ready.

This is the sample project for Ambio's Getting Started tour. None of it runs
anywhere: change it as much as you like.

## Layout

- `src/api` takes HTTP requests and checks who is asking.
- `src/orders` builds carts, prices them and places orders.
- `src/menu` is the catalogue of drinks and food.
- `src/billing` charges cards through Stripe and writes receipts.
- `src/loyalty` gives points for every order.
- `src/storage` talks to Postgres and caches in Redis.
- `src/notifications` sends email through SendGrid.

Agents working here read [AGENTS.md](AGENTS.md) first.
