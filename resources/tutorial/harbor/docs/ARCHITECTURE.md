# How Harbor fits together

A request arrives at the API, which checks the customer and hands the work to
Orders. Orders prices the cart with the menu, asks Billing to charge the card
and saves the order through Storage. When the order is placed, Notifications
emails a receipt and Loyalty adds points.

Storage is the only part that talks to Postgres or Redis. Billing is the only
part that talks to Stripe.
