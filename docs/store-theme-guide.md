# Store theme and vertical configuration guide

This guide explains how to configure the same commerce platform for another
brand or retail vertical, such as a bookstore or another sports store. It is an
operational guide only. The examples below are templates and are not applied by
this document.

## 1. Understand the configuration layers

Changing a store is more than changing colours. Keep these concerns separate:

| Layer | Purpose | Main tables or API |
| --- | --- | --- |
| Store | Tenant identity, locale, currency and vertical | `core.stores` |
| Archetype | Reusable defaults for bookstore, sports, warehouse, grocery, music or general commerce | `core.store_archetypes`, `core.archetype_features` |
| Features | Store-specific capability switches and values | `core.store_features` |
| Theme | Colours, typography, spacing and visual assets | `core.themes`, `core.theme_tokens`, `core.theme_assets` |
| Content | Localized headings, announcements and editorial copy | `core.content_entries` |
| Navigation | Store-specific menus and destinations | `core.navigation_menus`, `core.navigation_items` |
| Catalogue | Categories, product types, attributes and variants | `catalog.*` |

Use semantic configuration. For example, define `color.primary` instead of a
component-specific token such as `greenCheckoutButton`. Semantic tokens let the
same screen work across different brands.

## 2. Decide whether this is a rebrand or a new store

Choose one of these paths before making changes:

- **Rebrand the same store:** Keep the existing `store_id`, catalogue, customers
  and orders. Create a new theme version and new content entries for that store.
- **Create a new store:** Create a separate row in `core.stores`. Every theme,
  feature, content, catalogue, inventory, integration and role record must use
  the new `store_id`.

Do not reuse one store row for two concurrently operating brands. Store-scoped
foreign keys and order history are designed around a stable tenant identity.

## 3. Review current implementation constraints

The database and API support tenant selection through `X-Store-Code`, but the
current Angular storefront is still Stride-oriented:

- it sends `X-Store-Code: stride`;
- it displays the `STRIDE.` wordmark directly in the template;
- several headings and product illustrations are sports-specific;
- it reads only these theme tokens today:
  `color.background`, `color.surface`, `color.text`, `color.muted`,
  `color.primary`, `color.hero`, `color.border`, `color.soft`,
  `type.display.family`, `type.body.family` and `card.radius`;
- it fetches theme assets but does not yet bind them to the logo, hero or product
  image components;
- changing a font-family token does not automatically download that font. The
  font must already be available through CSS or a hosted font asset.

Therefore, another sports brand can be represented mostly through current
configuration. A complete zero-code bookstore conversion additionally requires
a one-time frontend change to resolve the store code from hostname/runtime
configuration and replace hard-coded brand/editorial elements with content and
asset keys. Those changes are intentionally outside this guide.

## 4. Create the store identity

Skip this section for a rebrand of an existing store.

Create a unique store code and select a supported archetype. Use a migration or
an audited administration script rather than editing `api/schema.sql` on a live
database. That schema file drops and recreates application schemas.

Example template:

```sql
INSERT INTO core.stores (
  code,
  name,
  legal_name,
  vertical,
  status,
  default_locale,
  default_currency,
  default_timezone,
  support_email,
  invoice_prefix
) VALUES (
  '<store-code>',
  '<display-name>',
  '<legal-name>',
  '<bookstore-or-sports>',
  'draft',
  'en-IN',
  'INR',
  'Asia/Kolkata',
  '<support-email>',
  '<invoice-prefix>'
)
RETURNING id;
```

Keep the store in `draft` status until its configuration, catalogue, inventory,
integrations and staff access have been validated.

## 5. Materialize the archetype features

The predefined archetypes currently include:

- `bookstore`: ISBN, author, publisher, language, publication date and format;
- `sports`: sport, material, gender and care attributes, with size/colour
  variants;
- `warehouse`: multi-location inventory, bins and B2B ordering;
- `grocery`: pack, weight, origin, shelf-life and storage attributes;
- `music`: instrument, finish and connectivity attributes;
- `general`: generic commerce defaults.

`core.archetype_features` is a reusable master definition. The current feature
API reads `core.store_features`, so copy the chosen archetype values into the
new store instead of assuming they are applied automatically.

```sql
INSERT INTO core.store_features (store_id, feature_key, enabled, value)
SELECT
  '<store-id>',
  feature_key,
  enabled,
  value
FROM core.archetype_features
WHERE archetype_code = '<bookstore-or-sports>'
ON CONFLICT (store_id, feature_key) DO UPDATE
SET enabled = EXCLUDED.enabled,
    value = EXCLUDED.value,
    updated_at = now();
```

Then add store-specific overrides. Typical examples are guest checkout, COD,
returns, promotions, reviews and notification channels.

Verify the effective result:

```sh
curl -H 'X-Store-Code: <store-code>' \
  http://localhost:3000/api/v1/store/features
```

## 6. Create a new theme version

Never edit the active theme in place for a production store. Create a draft
version so the current storefront remains the rollback target.

The administration API can list themes, update tokens and activate a theme. It
does not currently create a theme row, so create the draft through a migration
or controlled SQL transaction.

To clone the active theme as a starting point:

```sql
BEGIN;

WITH source_theme AS (
  SELECT id, store_id, code, name, version
  FROM core.themes
  WHERE store_id = '<store-id>'
    AND is_active = true
), new_theme AS (
  INSERT INTO core.themes (
    store_id, code, name, status, version, is_active
  )
  SELECT
    store_id,
    '<new-theme-code>',
    '<new-theme-name>',
    'draft',
    version + 1,
    false
  FROM source_theme
  RETURNING id
)
INSERT INTO core.theme_tokens (
  theme_id, token_key, token_type, value, description
)
SELECT
  new_theme.id,
  token.token_key,
  token.token_type,
  token.value,
  token.description
FROM new_theme
CROSS JOIN source_theme
JOIN core.theme_tokens token ON token.theme_id = source_theme.id;

COMMIT;
```

If the selected store does not have an active theme, insert a new draft theme
and its complete token set instead of using the clone example.

## 7. Define the semantic theme tokens

Use a complete, accessible token set even if the current frontend consumes only
a subset. This prevents each future channel from inventing its own colours.

Recommended baseline:

| Token | Type | Purpose |
| --- | --- | --- |
| `color.primary` | `color` | Primary actions and brand emphasis |
| `color.secondary` | `color` | Supporting brand colour |
| `color.accent` | `color` | Badges and promotional emphasis |
| `color.background` | `color` | Page background |
| `color.surface` | `color` | Cards, drawers and modal surfaces |
| `color.text` | `color` | Default text |
| `color.muted` | `color` | Secondary text |
| `color.border` | `color` | Borders and dividers |
| `color.hero` | `color` | Hero/editorial background |
| `color.soft` | `color` | Subtle fills and chips |
| `color.onPrimary` | `color` | Text rendered over primary colour |
| `color.inverse` | `color` | Text rendered over dark surfaces |
| `color.success` | `color` | Success feedback |
| `color.warning` | `color` | Warning feedback |
| `color.error` | `color` | Error feedback |
| `color.info` | `color` | Informational feedback |
| `type.display.family` | `font_family` | Editorial and display headings |
| `type.body.family` | `font_family` | Body and interface text |
| `type.body.size` | `font_size` | Default body size |
| `type.body.line_height` | `line_height` | Default body line height |
| `card.radius` | `radius` | Shared card corner radius |

Illustrative direction only:

- A **bookstore** might use warm paper backgrounds, dark ink text, a restrained
  burgundy or forest primary, and a serif display family.
- A **sports store** might use high-contrast neutrals, an energetic accent, a
  condensed display family and tighter card radii.

Check text/background combinations against WCAG contrast requirements before
activation. Do not encode meaning using colour alone.

Update a draft token through the administration API:

```sh
curl -X PUT \
  -H 'Authorization: Bearer <owner-or-store-manager-token>' \
  -H 'X-Store-Code: <store-code>' \
  -H 'Content-Type: application/json' \
  http://localhost:3000/api/v1/admin/themes/<theme-id>/tokens/color.primary \
  -d '{"type":"color","value":"<hex-colour>"}'
```

Repeat for each token. Avoid mixing token changes with activation in the same
manual step.

## 8. Configure theme assets

Store assets in an object store or CDN and save stable HTTPS URLs in
`core.theme_assets`. Do not store binary files in PostgreSQL.

Suggested keys:

- `brand.logo.primary`
- `brand.logo.inverse`
- `brand.favicon`
- `home.hero.primary`
- `email.logo`
- `placeholder.product`

Every meaningful image needs `alt_text`. Decorative images should be marked as
decorative at the rendering layer. Record dimensions, focal point or crop hints
inside `metadata` when different devices use the same asset.

The current API returns assets from `GET /api/v1/store/theme`, but the current
Angular templates do not yet render them. Treat asset configuration as readying
the data contract until that binding is implemented.

## 9. Replace store content

Keep brand language out of theme tokens. Use `core.content_entries` for copy,
localization and channel-specific variants.

The current homepage reads:

- `home.hero.eyebrow`
- `home.hero.title`
- `home.hero.body`
- `home.hero.cta`

Other useful keys include:

- `announcement.free_shipping`
- `home.featured.title`
- `home.editorial.title`
- `home.newsletter.title`
- `footer.tagline`
- `checkout.delivery_message`

Example API request:

```sh
curl -X PUT \
  -H 'Authorization: Bearer <owner-or-store-manager-token>' \
  -H 'X-Store-Code: <store-code>' \
  -H 'Content-Type: application/json' \
  http://localhost:3000/api/v1/admin/content/home.hero.title \
  -d '{
    "locale":"en-IN",
    "channel":"web",
    "type":"text",
    "value":"<store-specific-heading>"
  }'
```

Create separate entries for each required locale and channel. Use `all` only
when the same content genuinely works on web, mobile and other consumers.

Verify published content:

```sh
curl -H 'X-Store-Code: <store-code>' \
  'http://localhost:3000/api/v1/content?prefix=home.&locale=en-IN&channel=web'
```

## 10. Configure navigation

Create menus and menu items for the vertical instead of preserving sports
categories in a bookstore.

Example structures:

**Bookstore**

- New releases
- Fiction
- Non-fiction
- Children
- Authors
- Offers

**Sports store**

- New arrivals
- Running
- Training
- Outdoor
- Footwear
- Offers

Use `target_type` values deliberately:

- `category` for a category slug;
- `collection` for a curated collection;
- `page` for editorial content;
- `search` for a stored search/facet destination;
- `url` only when the destination cannot be represented internally.

The current Angular header builds its primary category links from the catalogue
category API rather than `core.navigation_menus`. Configure navigation now for
future channel consistency, but expect category records to control the current
header until menu rendering is connected.

## 11. Configure vertical catalogue data

Theme configuration does not change the product model. Define the appropriate
catalogue structures separately:

### Bookstore

Create a book product type and typed attributes such as ISBN, author, publisher,
language, publication date and page count. Use variants for commercially
distinct formats such as paperback, hardcover, ebook or audiobook.

### Sports store

Create product types for footwear, apparel and equipment. Use typed attributes
for sport, material, gender and care instructions. Use variants for sellable
size and colour combinations.

Categories, collection membership, product media, prices and stock must all be
scoped to the new store. A visually complete theme with no catalogue data will
still produce an empty storefront.

## 12. Configure integrations and operations

Before activating a new store, configure its own records in
`integration.store_integrations`:

- payment provider and test/live status;
- email, SMS, push or WhatsApp notification provider;
- shipping/rate/tracking provider;
- hosting/deployment integration where applicable.

Secret values belong in a secret manager. Store only `secret_reference` in the
database. Do not copy another tenant's credentials when cloning configuration.

Also create at least one inventory location, default price list, shipping method
and owner membership for the new store.

## 13. Validate before activation

Test the new store explicitly with `X-Store-Code`; do not rely on the server's
default store.

```sh
curl -H 'X-Store-Code: <store-code>' http://localhost:3000/api/v1/store
curl -H 'X-Store-Code: <store-code>' http://localhost:3000/api/v1/store/theme
curl -H 'X-Store-Code: <store-code>' http://localhost:3000/api/v1/store/features
curl -H 'X-Store-Code: <store-code>' http://localhost:3000/api/v1/categories
curl -H 'X-Store-Code: <store-code>' http://localhost:3000/api/v1/products
```

Minimum release checklist:

- store code resolves to the intended tenant;
- exactly one theme will be active after activation;
- all required semantic tokens exist;
- fonts are licensed, hosted and load successfully;
- text contrast and keyboard focus are accessible;
- hero, logo and product assets work on desktop and mobile;
- content exists for every supported locale;
- categories, prices and stock are store-scoped;
- checkout, payment failure and retry paths pass;
- transactional notifications use test destinations;
- order numbers, taxes, returns and shipping settings are correct;
- no integration secret is exposed through a public setting or API response.

## 14. Activate the theme

Activation is atomic: the API first deactivates the current theme and then
activates the selected theme for the store.

```sh
curl -X POST \
  -H 'Authorization: Bearer <owner-or-store-manager-token>' \
  -H 'X-Store-Code: <store-code>' \
  http://localhost:3000/api/v1/admin/themes/<theme-id>/activation
```

After activation, repeat the public theme/content checks and run a storefront
smoke test using the target store code. Change a new store from `draft` to
`active` only after the end-to-end checks pass.

## 15. Roll back safely

Keep the previous published theme record. If the new theme causes a visual or
accessibility regression, activate the previous theme ID using the same
activation endpoint. Do not attempt to reconstruct the old theme by manually
reversing individual token changes.

Theme rollback does not roll back content, navigation, features, catalogue or
integrations. Version and deploy those changes separately so each layer has a
clear rollback procedure.

## Recommended rollout order

1. Create the store in `draft` status.
2. Materialize archetype features and store overrides.
3. Create catalogue types, categories and sample products.
4. Create a draft theme version and tokens.
5. Upload and register assets.
6. Publish localized content and navigation.
7. Configure inventory, pricing, shipping and integrations in test mode.
8. Validate APIs, accessibility, responsive layouts and checkout.
9. Activate the theme.
10. Enable the store and monitor errors, conversion and checkout latency.

This sequence keeps branding work independent from order and payment history,
provides an immediate theme rollback, and avoids maintaining separate codebases
for each retail vertical.
