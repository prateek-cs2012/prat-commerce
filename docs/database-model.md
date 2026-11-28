# Configurable commerce database model

This model is derived from the Penpot file's three tenant archetypes (Stride,
Resonance, and FreshCart), shared web/mobile purchase flows, and merchant admin
flows. PostgreSQL remains the system of record. No storefront or API business
logic is changed in this phase.

## Recommendation

Use one multi-tenant schema and make variation data-driven. Do not fork the
codebase into bookstore, sports-store, grocery, or warehouse editions.

- `core.feature_definitions` is the master catalogue of supported capabilities.
  `core.store_features` enables or configures them per store.
- `catalog.product_types` plus typed attribute definitions cover vertical data:
  ISBN/author/publisher for books, size/material/sport for sports, pack/weight and
  shelf-life for grocery, and dimensions/bin metadata for warehouse catalogues.
- Product variants model sellable combinations such as shoe size and colour,
  guitar finish, grocery pack size, or book format.
- `core.themes`, semantic theme tokens, assets, content entries, and navigation
  menus separate branding and editorial content from shared layouts.
- Provider-neutral integration records select payment, notification, hosting,
  shipping, identity, or tax adapters. Only non-secret configuration is stored
  as JSON; credentials are external secret-manager references.

## Bounded contexts

| PostgreSQL schema | Responsibility |
| --- | --- |
| `core` | Stores, domains, settings, feature flags, themes, content, navigation |
| `iam` | Identities, sessions, tenant roles, addresses, consent |
| `catalog` | Product types, attributes, categories, products, variants, media, reviews |
| `inventory` | Locations, stock, reservations, immutable stock movements |
| `pricing` | Price lists, variant prices, promotions |
| `sales` | Carts, checkout, orders, payment ledger, invoices, fulfillment, returns |
| `integration` | Provider catalogue, tenant adapter configuration, webhooks |
| `notification` | Templates, devices, message queue, delivery attempts |
| `ops` | Transactional outbox, idempotency records, audit log |

## Important integrity decisions

- Money is stored in minor units using `bigint`; currency is captured on every
  price/order/payment boundary.
- Orders and invoices retain immutable product, price, tax, and address
  snapshots. Catalogue edits cannot rewrite commercial history.
- Inventory is tracked by variant and location. `on_hand`, `reserved`, safety
  stock, and generated available stock prevent ambiguous quantities.
- Payment attempts and refunds retain provider references. Card credentials are
  never stored.
- Store-scoped foreign keys include `store_id` on high-risk commerce paths to
  prevent cross-tenant references at the database layer.
- Outbox and idempotency tables are present from day one because duplicate
  payment, inventory, and notification side effects directly affect customers.

## Integration routing

`integration.provider_catalog` defines an adapter's type and capabilities.
`integration.store_integrations` binds a provider to a store with priority,
status, public config, and a `secret_reference`. This supports:

- payment routing and fallback without embedding Razorpay/Stripe/PayU columns;
- email, SMS, push, and WhatsApp providers behind one notification queue;
- Docker, cloud, or deployment-webhook hosting records without coupling runtime
  credentials to application data.

Provider-specific payloads are retained only at integration boundaries. Core
orders, payments, and messages use provider-neutral states.

## Application migration boundary

The previous MVP tables are intentionally removed. The current NestJS queries
still target that model and are not migrated in this phase, as requested. The
next phase should add tenant resolution and repositories against the new
schemas before re-enabling catalogue, cart, checkout, and notification flows.
Row-level security can then be enabled after every request reliably sets a
trusted store context; enabling it before that plumbing exists would cause
unsafe bypasses or production outages.
