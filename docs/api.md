# Commerce API v1

The API is a clean replacement for the retired routes. It deliberately exposes
no backward-compatibility aliases. All routes begin with `/api/v1`.

Interactive documentation is served at `/api/docs`, with machine-readable JSON
at `/api/docs/openapi.json` and YAML at `/api/docs/openapi.yaml`. Swagger includes
request schemas, tenant and idempotency headers, bearer authentication, and the
guest-order-token alternative. It can be disabled with `SWAGGER_ENABLED=false`.

## Access model

Public catalogue calls need no credentials. A bearer session identifies a user
and their store role. Owner, store manager, fulfillment, and support roles are
checked per administration route. A guest receives an order token exactly once
when an order is first created and must retain it for order, payment,
cancellation, invoice, and return calls.

`X-Store-Code` resolves the tenant before authentication and defaults to
`stride`. Do not infer tenant identity from request data.

## Endpoint map

### Storefront and configuration

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Database and schema readiness |
| GET | `/store` | Store identity and public settings |
| GET | `/store/features` | Effective feature flags/config values |
| GET | `/store/theme` | Active typography, theme tokens, and assets |
| GET | `/content` | Published content by prefix, locale, and channel |
| GET | `/categories` | Active category tree |
| GET | `/products` | Search/filter/paginate active products |
| GET | `/products/:slug` | Product, variants, attributes, media, prices, stock |

### Identity and account

| Method | Path | Purpose |
|---|---|---|
| POST | `/auth/register` | Register a customer |
| POST | `/auth/login` | Create a 24-hour bearer session |
| DELETE | `/auth/session` | Revoke current session |
| GET/PATCH | `/account` | Read/update profile |
| GET/POST | `/account/addresses` | List/create saved addresses |
| DELETE | `/account/addresses/:id` | Delete an address |
| GET/PUT | `/account/preferences` | Communication preferences |
| PUT | `/account/devices/:token` | Register a push device token |

### Cart, checkout, and after-sales

| Method | Path | Purpose |
|---|---|---|
| POST | `/carts` | Create customer or anonymous cart |
| GET | `/carts/:id` | Retrieve cart totals/items |
| POST | `/carts/:id/items` | Add quantity with stock guard |
| PATCH/DELETE | `/carts/:id/items/:itemId` | Set quantity/remove item |
| GET | `/carts/:id/shipping-options` | Price eligible shipping methods |
| POST | `/orders` | Idempotently convert cart to order |
| GET | `/orders` | Customer order history |
| GET | `/orders/:id` | Authenticated or guest-token order detail |
| POST | `/orders/:id/payments` | Capture payment or confirm COD and reserve stock |
| POST | `/orders/:id/cancellation` | Cancel an unpaid order |
| GET | `/orders/:id/invoice` | Immutable invoice snapshot |
| POST | `/orders/:id/returns` | Request eligible delivered-item returns |

### Administration

All paths below begin with `/admin` and require an allowed staff role.

| Method | Path | Purpose |
|---|---|---|
| GET | `/dashboard` | Sales/order/stock metrics |
| GET/POST | `/categories` | List/create categories |
| GET/POST | `/products` | List/create products, variants, price, initial stock |
| PATCH | `/products/:id` | Update product content/status |
| GET/POST | `/products/:id/images` | List images/upload an image and generate S3 renditions |
| GET/PATCH/DELETE | `/products/:id/images/:imageId` | Read/update metadata/delete an image and its renditions |
| PUT | `/products/:id/images/:imageId/content` | Replace image content and regenerate every rendition |
| GET | `/inventory` | Stock across locations |
| POST | `/inventory/adjustments` | Audited atomic stock adjustment |
| GET | `/orders` | Operations order queue |
| GET | `/orders/:id` | Full order detail |
| POST | `/orders/:id/transitions` | Advance fulfillment state |
| POST | `/orders/:id/shipments` | Create fulfillment, shipment, and tracking event |
| GET | `/customers` | Customer and lifetime-value view |
| GET | `/payments` | Payment ledger |
| POST | `/payments/:id/refunds` | Partial/full provider-neutral refund |
| GET | `/returns` | Return queue |
| POST | `/returns/:id/transitions` | Approve, receive, reject, or cancel return |
| GET/PATCH | `/integrations[/:id]` | Inspect/update provider configuration |
| GET | `/themes` | List theme versions/tokens |
| POST | `/themes/:id/activation` | Atomically activate one theme |
| PUT | `/themes/:id/tokens/:key` | Upsert a design token |
| PUT | `/content/:key` | Upsert localized/channel content |
| GET/PUT | `/notification-templates[...]` | Version notification templates |
| GET | `/notification-deliveries` | Inspect asynchronous deliveries |
| GET/PUT | `/settings[...]` | Inspect/update namespaced store config |

## Checkout example

Create an anonymous cart (authenticated customers omit `anonymousId` and send a
bearer token):

```http
POST /api/v1/carts
X-Store-Code: stride
Content-Type: application/json

{"anonymousId":"browser-6c9141"}
```

Add a variant, choose a result from `GET /carts/:id/shipping-options`, and place
the order:

```http
POST /api/v1/orders
X-Store-Code: stride
Idempotency-Key: checkout-browser-6c9141-1
Content-Type: application/json

{
  "cartId": "<cart-id>",
  "shippingMethodId": "<shipping-method-id>",
  "customer": {"email":"buyer@example.com","phone":"+919999999999"},
  "shippingAddress": {
    "recipientName":"Buyer",
    "phone":"+919999999999",
    "line1":"1 Market Road",
    "city":"Bengaluru",
    "state":"Karnataka",
    "postalCode":"560001",
    "countryCode":"IN"
  }
}
```

Retrying with the same idempotency key returns the original order and never
creates a duplicate. The initial guest response includes `orderAccessToken`;
retries intentionally do not issue another token. Payment requests use that
token and a method of `upi`, `card`, `wallet`, `net_banking`, or `cod`.

## Consistency and failure behavior

- Cart additions validate the resulting total quantity, not only the increment.
- Stock is reserved under row locks before an external payment capture and is
  released if the provider fails.
- Inventory is committed only after capture/COD confirmation, with an immutable
  stock movement.
- Order creation and notification enqueue occur in the same transaction.
- Provider calls are bounded by a 10-second timeout. Notification delivery is
  asynchronous and retried, so it cannot reduce checkout availability.
- Fulfillment transitions are explicit and reject illegal state jumps.
- Refund totals are locked and cannot exceed the captured payment.
