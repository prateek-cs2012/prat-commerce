-- Prat Commerce database model
-- PostgreSQL 17. Recreates the application schemas from scratch.

BEGIN;

DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS ops CASCADE;
DROP SCHEMA IF EXISTS notification CASCADE;
DROP SCHEMA IF EXISTS integration CASCADE;
DROP SCHEMA IF EXISTS sales CASCADE;
DROP SCHEMA IF EXISTS pricing CASCADE;
DROP SCHEMA IF EXISTS inventory CASCADE;
DROP SCHEMA IF EXISTS catalog CASCADE;
DROP SCHEMA IF EXISTS iam CASCADE;
DROP SCHEMA IF EXISTS core CASCADE;

CREATE SCHEMA public;
CREATE SCHEMA core;
CREATE SCHEMA iam;
CREATE SCHEMA catalog;
CREATE SCHEMA inventory;
CREATE SCHEMA pricing;
CREATE SCHEMA sales;
CREATE SCHEMA integration;
CREATE SCHEMA notification;
CREATE SCHEMA ops;

CREATE OR REPLACE FUNCTION core.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TABLE core.store_archetypes (
  code text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL,
  default_settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(default_settings) = 'object')
);

CREATE TABLE core.stores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  name text NOT NULL,
  legal_name text,
  vertical text NOT NULL DEFAULT 'general' REFERENCES core.store_archetypes(code) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'archived')),
  default_locale text NOT NULL DEFAULT 'en-IN',
  default_currency char(3) NOT NULL DEFAULT 'INR' CHECK (default_currency ~ '^[A-Z]{3}$'),
  default_timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  support_email text,
  support_phone text,
  gstin text,
  invoice_prefix text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code),
  UNIQUE (id, code)
);
CREATE TRIGGER stores_updated_at BEFORE UPDATE ON core.stores
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE core.store_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  hostname text NOT NULL,
  kind text NOT NULL DEFAULT 'storefront' CHECK (kind IN ('storefront', 'admin', 'api', 'redirect')),
  is_primary boolean NOT NULL DEFAULT false,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'failed')),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hostname)
);
CREATE UNIQUE INDEX store_domains_one_primary_per_kind
  ON core.store_domains (store_id, kind) WHERE is_primary;

CREATE TABLE core.store_settings (
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  namespace text NOT NULL,
  key text NOT NULL,
  value jsonb NOT NULL,
  is_public boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, namespace, key)
);

CREATE TABLE core.schema_migrations (
  version text PRIMARY KEY,
  name text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.feature_definitions (
  key text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL,
  value_type text NOT NULL CHECK (value_type IN ('boolean', 'number', 'string', 'json')),
  default_value jsonb NOT NULL,
  config_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  lifecycle text NOT NULL DEFAULT 'stable' CHECK (lifecycle IN ('experimental', 'stable', 'deprecated')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.store_features (
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  feature_key text NOT NULL REFERENCES core.feature_definitions(key) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT true,
  value jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, feature_key)
);

CREATE TABLE core.archetype_features (
  archetype_code text NOT NULL REFERENCES core.store_archetypes(code) ON DELETE CASCADE,
  feature_key text NOT NULL REFERENCES core.feature_definitions(key) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  value jsonb,
  PRIMARY KEY (archetype_code, feature_key)
);

CREATE TABLE core.themes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  is_active boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, code, version),
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX themes_one_active_per_store ON core.themes (store_id) WHERE is_active;
CREATE TRIGGER themes_updated_at BEFORE UPDATE ON core.themes
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE core.theme_tokens (
  theme_id uuid NOT NULL REFERENCES core.themes(id) ON DELETE CASCADE,
  token_key text NOT NULL,
  token_type text NOT NULL CHECK (token_type IN (
    'color', 'font_family', 'font_size', 'font_weight', 'line_height', 'letter_spacing',
    'spacing', 'radius', 'shadow', 'dimension', 'number', 'string'
  )),
  value jsonb NOT NULL,
  description text,
  PRIMARY KEY (theme_id, token_key)
);

CREATE TABLE core.theme_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  theme_id uuid NOT NULL REFERENCES core.themes(id) ON DELETE CASCADE,
  asset_key text NOT NULL,
  asset_type text NOT NULL CHECK (asset_type IN ('logo', 'favicon', 'hero', 'image', 'font', 'icon')),
  uri text NOT NULL,
  alt_text text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (theme_id, asset_key)
);

CREATE TABLE core.content_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  content_key text NOT NULL,
  locale text NOT NULL DEFAULT 'en-IN',
  channel text NOT NULL DEFAULT 'all' CHECK (channel IN ('all', 'web', 'mobile', 'admin', 'email', 'sms', 'push', 'whatsapp')),
  content_type text NOT NULL CHECK (content_type IN ('text', 'rich_text', 'image', 'link', 'json')),
  value jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  published_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, content_key, locale, channel)
);

CREATE TABLE core.navigation_menus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  locale text NOT NULL DEFAULT 'en-IN',
  channel text NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'mobile', 'admin')),
  UNIQUE (store_id, code, locale, channel),
  UNIQUE (id, store_id)
);

CREATE TABLE core.navigation_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  menu_id uuid NOT NULL,
  parent_id uuid,
  label text NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('url', 'category', 'collection', 'page', 'search')),
  target_value text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  is_enabled boolean NOT NULL DEFAULT true,
  FOREIGN KEY (menu_id, store_id) REFERENCES core.navigation_menus(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id) REFERENCES core.navigation_items(id) ON DELETE CASCADE,
  UNIQUE (id, store_id)
);

CREATE TABLE iam.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text,
  phone text,
  password_hash text,
  full_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'locked', 'deleted')),
  email_verified_at timestamptz,
  phone_verified_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_unique ON iam.users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_phone_unique ON iam.users (phone) WHERE phone IS NOT NULL;
CREATE TRIGGER users_updated_at BEFORE UPDATE ON iam.users
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE iam.auth_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  provider_subject text NOT NULL,
  profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_subject),
  UNIQUE (user_id, provider)
);

CREATE TABLE iam.sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  store_id uuid REFERENCES core.stores(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ip_address inet,
  user_agent text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_active_by_user ON iam.sessions (user_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE iam.verification_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES iam.users(id) ON DELETE CASCADE,
  destination text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('signup', 'login', 'password_reset', 'phone_change', 'email_change')),
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE iam.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  UNIQUE NULLS NOT DISTINCT (store_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE iam.permissions (
  key text PRIMARY KEY,
  description text NOT NULL
);

CREATE TABLE iam.role_permissions (
  role_id uuid NOT NULL REFERENCES iam.roles(id) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES iam.permissions(key) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE iam.store_memberships (
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES iam.roles(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, user_id),
  FOREIGN KEY (role_id, store_id) REFERENCES iam.roles(id, store_id) ON DELETE RESTRICT
);

CREATE TABLE iam.customer_profiles (
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  customer_number bigint GENERATED ALWAYS AS IDENTITY,
  locale text NOT NULL DEFAULT 'en-IN',
  marketing_status text NOT NULL DEFAULT 'unknown' CHECK (marketing_status IN ('unknown', 'opted_in', 'opted_out')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, user_id),
  UNIQUE (store_id, customer_number)
);

CREATE TABLE iam.addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  label text,
  recipient_name text NOT NULL,
  phone text,
  line1 text NOT NULL,
  line2 text,
  city text NOT NULL,
  state text,
  postal_code text NOT NULL,
  country_code char(2) NOT NULL DEFAULT 'IN' CHECK (country_code ~ '^[A-Z]{2}$'),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX addresses_one_default ON iam.addresses (store_id, user_id) WHERE is_default;

CREATE TABLE iam.customer_consents (
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('transactional', 'marketing')),
  channel text NOT NULL CHECK (channel IN ('email', 'sms', 'push', 'whatsapp')),
  status text NOT NULL CHECK (status IN ('granted', 'denied', 'withdrawn')),
  source text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, user_id, purpose, channel)
);

CREATE TABLE catalog.brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  UNIQUE (store_id, slug),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  parent_id uuid,
  name text NOT NULL,
  slug text NOT NULL,
  description text,
  image_uri text,
  position integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (parent_id, store_id) REFERENCES catalog.categories(id, store_id) ON DELETE RESTRICT,
  UNIQUE (store_id, slug),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.product_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  description text,
  UNIQUE (store_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.attribute_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  product_type_id uuid,
  code text NOT NULL,
  name text NOT NULL,
  data_type text NOT NULL CHECK (data_type IN ('text', 'number', 'boolean', 'date', 'json')),
  unit text,
  is_required boolean NOT NULL DEFAULT false,
  is_filterable boolean NOT NULL DEFAULT false,
  is_searchable boolean NOT NULL DEFAULT false,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  position integer NOT NULL DEFAULT 0,
  FOREIGN KEY (product_type_id, store_id) REFERENCES catalog.product_types(id, store_id) ON DELETE CASCADE,
  UNIQUE (store_id, product_type_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.option_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  display_type text NOT NULL DEFAULT 'select' CHECK (display_type IN ('select', 'swatch', 'button', 'text')),
  position integer NOT NULL DEFAULT 0,
  UNIQUE (store_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.option_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  option_id uuid NOT NULL,
  code text NOT NULL,
  label text NOT NULL,
  swatch_value text,
  position integer NOT NULL DEFAULT 0,
  FOREIGN KEY (option_id, store_id) REFERENCES catalog.option_definitions(id, store_id) ON DELETE CASCADE,
  UNIQUE (option_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  product_type_id uuid,
  brand_id uuid,
  name text NOT NULL,
  slug text NOT NULL,
  short_description text,
  description text,
  tax_code text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  seo_title text,
  seo_description text,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (product_type_id, store_id) REFERENCES catalog.product_types(id, store_id) ON DELETE RESTRICT,
  FOREIGN KEY (brand_id, store_id) REFERENCES catalog.brands(id, store_id) ON DELETE RESTRICT,
  UNIQUE (store_id, slug),
  UNIQUE (id, store_id)
);
CREATE INDEX products_store_status ON catalog.products (store_id, status, published_at DESC);
CREATE INDEX products_search ON catalog.products USING gin (
  to_tsvector('simple', coalesce(name, '') || ' ' || coalesce(short_description, '') || ' ' || coalesce(description, ''))
);
CREATE TRIGGER products_updated_at BEFORE UPDATE ON catalog.products
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE catalog.product_categories (
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  category_id uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  PRIMARY KEY (product_id, category_id),
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (category_id, store_id) REFERENCES catalog.categories(id, store_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX product_categories_one_primary ON catalog.product_categories (product_id) WHERE is_primary;

CREATE TABLE catalog.product_attribute_values (
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  attribute_id uuid NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (product_id, attribute_id),
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (attribute_id, store_id) REFERENCES catalog.attribute_definitions(id, store_id) ON DELETE CASCADE
);

CREATE TABLE catalog.product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  sku text NOT NULL,
  barcode text,
  title text NOT NULL,
  weight_grams integer CHECK (weight_grams IS NULL OR weight_grams >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'archived')),
  is_default boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE CASCADE,
  UNIQUE (store_id, sku),
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX product_variants_one_default ON catalog.product_variants (product_id) WHERE is_default;
CREATE UNIQUE INDEX product_variants_barcode_unique ON catalog.product_variants (store_id, barcode)
  WHERE barcode IS NOT NULL;
CREATE TRIGGER product_variants_updated_at BEFORE UPDATE ON catalog.product_variants
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE catalog.variant_option_values (
  store_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  option_id uuid NOT NULL,
  option_value_id uuid NOT NULL,
  PRIMARY KEY (variant_id, option_id),
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (option_id, store_id) REFERENCES catalog.option_definitions(id, store_id) ON DELETE RESTRICT,
  FOREIGN KEY (option_value_id, store_id) REFERENCES catalog.option_values(id, store_id) ON DELETE RESTRICT
);

CREATE TABLE catalog.product_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  variant_id uuid,
  media_type text NOT NULL CHECK (media_type IN ('image', 'video', 'document')),
  uri text NOT NULL,
  original_filename text,
  alt_text text,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE CASCADE,
  UNIQUE (id, store_id)
);
CREATE INDEX product_media_product_position ON catalog.product_media (store_id, product_id, position, id);
CREATE TRIGGER product_media_updated_at BEFORE UPDATE ON catalog.product_media
FOR EACH ROW EXECUTE FUNCTION core.set_updated_at();

CREATE TABLE catalog.product_media_renditions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  media_id uuid NOT NULL,
  rendition text NOT NULL CHECK (rendition IN ('original', 'thumbnail', 'full')),
  storage_provider text NOT NULL DEFAULT 's3' CHECK (storage_provider = 's3'),
  bucket text NOT NULL,
  object_key text NOT NULL,
  mime_type text NOT NULL,
  width integer NOT NULL CHECK (width > 0),
  height integer NOT NULL CHECK (height > 0),
  byte_size bigint NOT NULL CHECK (byte_size > 0),
  checksum_sha256 char(64) NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (media_id, store_id) REFERENCES catalog.product_media(id, store_id) ON DELETE CASCADE,
  UNIQUE (media_id, rendition),
  UNIQUE (bucket, object_key)
);
CREATE INDEX product_media_renditions_store_media ON catalog.product_media_renditions (store_id, media_id);

CREATE TABLE catalog.collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  description text,
  collection_type text NOT NULL DEFAULT 'manual' CHECK (collection_type IN ('manual', 'rule_based')),
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  UNIQUE (store_id, slug),
  UNIQUE (id, store_id)
);

CREATE TABLE catalog.collection_products (
  store_id uuid NOT NULL,
  collection_id uuid NOT NULL,
  product_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (collection_id, product_id),
  FOREIGN KEY (collection_id, store_id) REFERENCES catalog.collections(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE CASCADE
);

CREATE TABLE catalog.product_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  product_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE RESTRICT,
  order_item_id uuid,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title text,
  body text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'rejected')),
  verified_purchase boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE CASCADE,
  UNIQUE (store_id, product_id, user_id)
);

CREATE TABLE inventory.locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  location_type text NOT NULL CHECK (location_type IN ('store', 'warehouse', 'dark_store', 'supplier', 'virtual')),
  address jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_fulfillment_enabled boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (store_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE inventory.stock_levels (
  store_id uuid NOT NULL,
  location_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  on_hand integer NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  safety_stock integer NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
  reorder_point integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  available integer GENERATED ALWAYS AS (greatest(on_hand - reserved - safety_stock, 0)) STORED,
  PRIMARY KEY (location_id, variant_id),
  FOREIGN KEY (location_id, store_id) REFERENCES inventory.locations(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE CASCADE,
  CHECK (reserved <= on_hand)
);
CREATE INDEX stock_levels_low_stock ON inventory.stock_levels (store_id, location_id, available)
  WHERE available <= reorder_point;

CREATE TABLE inventory.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  location_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  cart_id uuid,
  order_id uuid,
  quantity integer NOT NULL CHECK (quantity > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'committed', 'released', 'expired')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (location_id, store_id) REFERENCES inventory.locations(id, store_id) ON DELETE RESTRICT,
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE RESTRICT
);
CREATE INDEX inventory_reservations_expiry ON inventory.reservations (expires_at) WHERE status = 'active';

CREATE TABLE inventory.stock_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid NOT NULL,
  location_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN (
    'receipt', 'sale', 'return', 'reservation', 'reservation_release', 'adjustment', 'transfer_in', 'transfer_out'
  )),
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0),
  before_quantity integer NOT NULL CHECK (before_quantity >= 0),
  after_quantity integer NOT NULL CHECK (after_quantity >= 0),
  reason text,
  reference_type text,
  reference_id text,
  actor_user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (location_id, store_id) REFERENCES inventory.locations(id, store_id) ON DELETE RESTRICT,
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE RESTRICT
);
CREATE INDEX stock_movements_lookup ON inventory.stock_movements (store_id, variant_id, occurred_at DESC);

CREATE TABLE pricing.price_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  is_default boolean NOT NULL DEFAULT false,
  starts_at timestamptz,
  ends_at timestamptz,
  UNIQUE (store_id, code),
  UNIQUE (id, store_id),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
CREATE UNIQUE INDEX price_lists_one_default_currency ON pricing.price_lists (store_id, currency) WHERE is_default;

CREATE TABLE pricing.variant_prices (
  store_id uuid NOT NULL,
  price_list_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  compare_at_minor bigint CHECK (compare_at_minor IS NULL OR compare_at_minor >= amount_minor),
  tax_inclusive boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (price_list_id, variant_id),
  FOREIGN KEY (price_list_id, store_id) REFERENCES pricing.price_lists(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE CASCADE
);

CREATE TABLE pricing.promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text,
  name text NOT NULL,
  promotion_type text NOT NULL CHECK (promotion_type IN ('percentage', 'fixed_amount', 'free_shipping', 'buy_x_get_y')),
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  benefits jsonb NOT NULL,
  usage_limit integer CHECK (usage_limit IS NULL OR usage_limit > 0),
  per_customer_limit integer CHECK (per_customer_limit IS NULL OR per_customer_limit > 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'expired')),
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE UNIQUE INDEX promotions_code_unique ON pricing.promotions (store_id, code) WHERE code IS NOT NULL;

CREATE TABLE sales.carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  anonymous_id text,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'converted', 'abandoned', 'expired')),
  promotion_code text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (user_id IS NOT NULL OR anonymous_id IS NOT NULL),
  UNIQUE (id, store_id)
);
CREATE INDEX carts_user_active ON sales.carts (store_id, user_id) WHERE status = 'active';

CREATE TABLE sales.cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  cart_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  added_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (cart_id, store_id) REFERENCES sales.carts(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE RESTRICT,
  UNIQUE (cart_id, variant_id)
);

CREATE TABLE sales.shipping_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  carrier_code text,
  service_level text,
  price_minor bigint NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  free_over_minor bigint CHECK (free_over_minor IS NULL OR free_over_minor >= 0),
  min_delivery_days integer CHECK (min_delivery_days IS NULL OR min_delivery_days >= 0),
  max_delivery_days integer CHECK (max_delivery_days IS NULL OR max_delivery_days >= min_delivery_days),
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (store_id, code),
  UNIQUE (id, store_id)
);

CREATE TABLE sales.tax_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  country_code char(2) NOT NULL,
  region_code text,
  registration_number text NOT NULL,
  tax_inclusive boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL,
  effective_to date,
  UNIQUE (store_id, country_code, region_code, registration_number)
);

CREATE TABLE sales.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE RESTRICT,
  order_number text NOT NULL,
  user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  cart_id uuid,
  idempotency_key text NOT NULL,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  item_subtotal_minor bigint NOT NULL CHECK (item_subtotal_minor >= 0),
  discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  shipping_minor bigint NOT NULL DEFAULT 0 CHECK (shipping_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  payment_status text NOT NULL DEFAULT 'pending' CHECK (payment_status IN (
    'pending', 'authorized', 'paid', 'partially_refunded', 'refunded', 'failed', 'cod_pending'
  )),
  fulfillment_status text NOT NULL DEFAULT 'unfulfilled' CHECK (fulfillment_status IN (
    'unfulfilled', 'confirmed', 'packing', 'packed', 'partially_shipped', 'shipped', 'delivered', 'returned', 'cancelled'
  )),
  order_status text NOT NULL DEFAULT 'open' CHECK (order_status IN ('open', 'completed', 'cancelled')),
  customer_email text,
  customer_phone text,
  placed_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (store_id, order_number),
  UNIQUE (store_id, idempotency_key),
  UNIQUE (id, store_id),
  FOREIGN KEY (cart_id, store_id) REFERENCES sales.carts(id, store_id) ON DELETE SET NULL (cart_id),
  CHECK (total_minor = item_subtotal_minor - discount_minor + shipping_minor + tax_minor)
);
CREATE INDEX orders_customer_history ON sales.orders (store_id, user_id, placed_at DESC);
CREATE INDEX orders_fulfillment_queue ON sales.orders (store_id, fulfillment_status, placed_at)
  WHERE order_status = 'open';

CREATE TABLE sales.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  product_id uuid,
  variant_id uuid,
  sku text NOT NULL,
  product_name text NOT NULL,
  variant_name text,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  attributes_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (product_id, store_id) REFERENCES catalog.products(id, store_id) ON DELETE SET NULL (product_id),
  FOREIGN KEY (variant_id, store_id) REFERENCES catalog.product_variants(id, store_id) ON DELETE SET NULL (variant_id),
  UNIQUE (id, store_id)
);
ALTER TABLE catalog.product_reviews
  ADD CONSTRAINT product_reviews_order_item_fk FOREIGN KEY (order_item_id, store_id)
  REFERENCES sales.order_items(id, store_id) ON DELETE SET NULL (order_item_id);

ALTER TABLE inventory.reservations
  ADD CONSTRAINT inventory_reservations_cart_fk FOREIGN KEY (cart_id, store_id)
  REFERENCES sales.carts(id, store_id) ON DELETE SET NULL (cart_id),
  ADD CONSTRAINT inventory_reservations_order_fk FOREIGN KEY (order_id, store_id)
  REFERENCES sales.orders(id, store_id) ON DELETE SET NULL (order_id);

CREATE TABLE sales.order_addresses (
  order_id uuid NOT NULL,
  store_id uuid NOT NULL,
  address_type text NOT NULL CHECK (address_type IN ('shipping', 'billing')),
  recipient_name text NOT NULL,
  phone text,
  line1 text NOT NULL,
  line2 text,
  city text NOT NULL,
  state text,
  postal_code text NOT NULL,
  country_code char(2) NOT NULL,
  PRIMARY KEY (order_id, address_type),
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE CASCADE
);

CREATE TABLE sales.order_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  status_type text NOT NULL CHECK (status_type IN ('order', 'payment', 'fulfillment')),
  from_status text,
  to_status text NOT NULL,
  reason text,
  actor_type text NOT NULL DEFAULT 'system' CHECK (actor_type IN ('customer', 'staff', 'system', 'integration')),
  actor_user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE CASCADE
);

CREATE TABLE sales.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  integration_id uuid,
  provider text NOT NULL,
  provider_payment_id text,
  method text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL,
  status text NOT NULL CHECK (status IN ('created', 'authorized', 'captured', 'failed', 'cancelled', 'refunded')),
  idempotency_key text NOT NULL,
  failure_code text,
  failure_message text,
  authorized_at timestamptz,
  captured_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE RESTRICT,
  UNIQUE (store_id, idempotency_key),
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX payments_provider_id_unique ON sales.payments (provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

CREATE TABLE sales.payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  request_reference text,
  provider_status text,
  response_code text,
  response_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (payment_id, store_id) REFERENCES sales.payments(id, store_id) ON DELETE CASCADE,
  UNIQUE (payment_id, attempt_number)
);

CREATE TABLE sales.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  provider_refund_id text,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  requested_by uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (payment_id, store_id) REFERENCES sales.payments(id, store_id) ON DELETE RESTRICT,
  CHECK (provider_refund_id IS NULL OR provider_refund_id <> '')
);
CREATE UNIQUE INDEX refunds_provider_id_unique ON sales.refunds (payment_id, provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;

CREATE TABLE sales.invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  invoice_number text NOT NULL,
  document_uri text,
  snapshot jsonb NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE RESTRICT,
  UNIQUE (store_id, invoice_number),
  UNIQUE (order_id)
);

CREATE TABLE sales.fulfillments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  location_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'picking', 'packed', 'handed_over', 'cancelled')),
  assigned_to uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  packed_at timestamptz,
  handed_over_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE RESTRICT,
  FOREIGN KEY (location_id, store_id) REFERENCES inventory.locations(id, store_id) ON DELETE RESTRICT,
  UNIQUE (id, store_id)
);

CREATE TABLE sales.fulfillment_items (
  store_id uuid NOT NULL,
  fulfillment_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (fulfillment_id, order_item_id),
  FOREIGN KEY (fulfillment_id, store_id) REFERENCES sales.fulfillments(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (order_item_id, store_id) REFERENCES sales.order_items(id, store_id) ON DELETE RESTRICT
);

CREATE TABLE sales.shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  fulfillment_id uuid NOT NULL,
  integration_id uuid,
  carrier text NOT NULL,
  tracking_number text,
  tracking_url text,
  status text NOT NULL DEFAULT 'label_created' CHECK (status IN (
    'label_created', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'returned'
  )),
  estimated_delivery_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  FOREIGN KEY (fulfillment_id, store_id) REFERENCES sales.fulfillments(id, store_id) ON DELETE RESTRICT,
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX shipments_tracking_unique ON sales.shipments (carrier, tracking_number)
  WHERE tracking_number IS NOT NULL;

CREATE TABLE sales.tracking_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  provider_event_id text,
  status text NOT NULL,
  description text,
  location text,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  FOREIGN KEY (shipment_id, store_id) REFERENCES sales.shipments(id, store_id) ON DELETE CASCADE,
  CHECK (provider_event_id IS NULL OR provider_event_id <> '')
);
CREATE UNIQUE INDEX tracking_events_provider_id_unique ON sales.tracking_events (shipment_id, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

CREATE TABLE sales.returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  return_number text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'received', 'refunded', 'rejected', 'cancelled')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  FOREIGN KEY (order_id, store_id) REFERENCES sales.orders(id, store_id) ON DELETE RESTRICT,
  UNIQUE (store_id, return_number),
  UNIQUE (id, store_id)
);

CREATE TABLE sales.return_items (
  store_id uuid NOT NULL,
  return_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  resolution text CHECK (resolution IN ('refund', 'replacement', 'store_credit')),
  PRIMARY KEY (return_id, order_item_id),
  FOREIGN KEY (return_id, store_id) REFERENCES sales.returns(id, store_id) ON DELETE CASCADE,
  FOREIGN KEY (order_item_id, store_id) REFERENCES sales.order_items(id, store_id) ON DELETE RESTRICT
);

CREATE TABLE integration.provider_catalog (
  code text PRIMARY KEY,
  integration_type text NOT NULL CHECK (integration_type IN ('payment', 'notification', 'hosting', 'shipping', 'identity', 'tax')),
  name text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(capabilities) = 'array'),
  config_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE integration.store_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  provider_code text NOT NULL REFERENCES integration.provider_catalog(code) ON DELETE RESTRICT,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled', 'test', 'active', 'error')),
  priority integer NOT NULL DEFAULT 100,
  is_default boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_reference text,
  health_status text NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown', 'healthy', 'degraded', 'unavailable')),
  last_health_check_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, provider_code, name),
  UNIQUE (id, store_id)
);
CREATE INDEX store_integrations_routing ON integration.store_integrations
  (store_id, provider_code, status, priority);

ALTER TABLE sales.payments
  ADD CONSTRAINT payments_integration_fk FOREIGN KEY (integration_id, store_id)
  REFERENCES integration.store_integrations(id, store_id) ON DELETE SET NULL (integration_id);
ALTER TABLE sales.shipments
  ADD CONSTRAINT shipments_integration_fk FOREIGN KEY (integration_id, store_id)
  REFERENCES integration.store_integrations(id, store_id) ON DELETE SET NULL (integration_id);

CREATE TABLE integration.webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  event_pattern text NOT NULL,
  endpoint_url text NOT NULL,
  secret_reference text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (integration_id, store_id) REFERENCES integration.store_integrations(id, store_id) ON DELETE CASCADE
);

CREATE TABLE integration.inbound_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  signature_valid boolean NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error text,
  FOREIGN KEY (integration_id, store_id) REFERENCES integration.store_integrations(id, store_id) ON DELETE RESTRICT,
  UNIQUE (integration_id, provider_event_id)
);

CREATE TABLE notification.device_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
  token text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invalid', 'revoked')),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, token)
);

CREATE TABLE notification.templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'sms', 'push', 'whatsapp', 'in_app')),
  locale text NOT NULL DEFAULT 'en-IN',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  subject_template text,
  body_template text NOT NULL,
  data_contract jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_at timestamptz,
  UNIQUE (store_id, event_key, channel, locale, version),
  UNIQUE (id, store_id)
);
CREATE UNIQUE INDEX notification_one_published_template
  ON notification.templates (store_id, event_key, channel, locale) WHERE status = 'published';

CREATE TABLE notification.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL,
  template_id uuid,
  integration_id uuid,
  event_key text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'sms', 'push', 'whatsapp', 'in_app')),
  destination text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  rendered_subject text,
  rendered_body text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'opened', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  provider_message_id text,
  sent_at timestamptz,
  delivered_at timestamptz,
  opened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (template_id, store_id) REFERENCES notification.templates(id, store_id) ON DELETE SET NULL (template_id),
  FOREIGN KEY (integration_id, store_id) REFERENCES integration.store_integrations(id, store_id) ON DELETE SET NULL (integration_id),
  UNIQUE (store_id, idempotency_key),
  CHECK (provider_message_id IS NULL OR provider_message_id <> '')
);
CREATE UNIQUE INDEX notification_provider_message_unique
  ON notification.messages (integration_id, provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX notification_queue ON notification.messages (next_attempt_at, created_at)
  WHERE status IN ('queued', 'failed');

CREATE TABLE notification.delivery_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES notification.messages(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  status text NOT NULL CHECK (status IN ('accepted', 'delivered', 'failed', 'bounced', 'rejected')),
  provider_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  error_message text,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, attempt_number)
);

CREATE TABLE ops.outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid REFERENCES core.stores(id) ON DELETE CASCADE,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  error text
);
CREATE INDEX outbox_pending ON ops.outbox_events (next_attempt_at, occurred_at) WHERE published_at IS NULL;

CREATE TABLE ops.idempotency_keys (
  store_id uuid NOT NULL REFERENCES core.stores(id) ON DELETE CASCADE,
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  response_code integer,
  response_body jsonb,
  locked_until timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, scope, idempotency_key)
);

CREATE TABLE ops.audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id uuid REFERENCES core.stores(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES iam.users(id) ON DELETE SET NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('customer', 'staff', 'system', 'integration')),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before_data jsonb,
  after_data jsonb,
  ip_address inet,
  correlation_id text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity ON ops.audit_log (store_id, entity_type, entity_id, occurred_at DESC);

-- Master feature catalogue. Store-level rows override these defaults.
INSERT INTO core.schema_migrations (version, name)
VALUES ('001', 'configurable multi-tenant commerce baseline');

INSERT INTO core.feature_definitions (key, name, description, value_type, default_value) VALUES
  ('catalog.variants', 'Product variants', 'Size, colour, finish, pack and other sellable combinations.', 'boolean', 'true'),
  ('catalog.typed_attributes', 'Typed product attributes', 'Vertical-specific fields such as ISBN, author, sport, material or expiry.', 'boolean', 'true'),
  ('catalog.reviews', 'Product reviews', 'Verified purchase ratings and review moderation.', 'boolean', 'true'),
  ('catalog.collections', 'Collections', 'Manual and rule-based merchandising collections.', 'boolean', 'true'),
  ('checkout.guest', 'Guest checkout', 'Allow checkout without a registered account.', 'boolean', 'true'),
  ('checkout.cod', 'Cash on delivery', 'Expose COD when an enabled payment integration supports it.', 'boolean', 'false'),
  ('inventory.multi_location', 'Multi-location inventory', 'Track stock and fulfillment by store or warehouse.', 'boolean', 'false'),
  ('inventory.reservations', 'Inventory reservations', 'Reserve stock during the configured checkout stage.', 'string', '"payment_success"'),
  ('inventory.low_stock', 'Low-stock alerts', 'Surface configurable variant/location reorder points.', 'boolean', 'true'),
  ('pricing.promotions', 'Promotions and coupons', 'Promotion rules, coupon limits and free-shipping offers.', 'boolean', 'true'),
  ('shipping.tracking', 'Shipment tracking', 'Carrier tracking events and customer tracking surfaces.', 'boolean', 'true'),
  ('returns.enabled', 'Returns', 'Customer return requests and merchant resolutions.', 'boolean', 'true'),
  ('notifications.email', 'Email notifications', 'Transactional and optional marketing email.', 'boolean', 'true'),
  ('notifications.sms', 'SMS notifications', 'Transactional and optional marketing SMS.', 'boolean', 'true'),
  ('notifications.push', 'Push notifications', 'Mobile and web push notifications.', 'boolean', 'true'),
  ('notifications.whatsapp', 'WhatsApp notifications', 'Opt-in WhatsApp notifications.', 'boolean', 'false'),
  ('storefront.dark_mode', 'Dark storefront', 'Use a dark semantic theme.', 'boolean', 'false'),
  ('b2b.enabled', 'B2B ordering', 'Company accounts, purchase orders and negotiated price lists.', 'boolean', 'false'),
  ('warehouse.bin_tracking', 'Warehouse bin tracking', 'Track physical bin locations for warehouse operations.', 'boolean', 'false');

INSERT INTO core.store_archetypes (code, name, description, default_settings) VALUES
  ('general', 'General commerce', 'Generic retail catalogue and checkout.', '{}'),
  ('bookstore', 'Book store', 'Books, authors, publishers, formats, ISBN and language facets.', '{"catalog":{"primaryIdentifier":"isbn"}}'),
  ('sports', 'Sports store', 'Apparel, footwear and equipment with size, colour and sport variants.', '{"catalog":{"variantAxes":["size","colour"]}}'),
  ('warehouse', 'Warehouse', 'Multi-location stock, barcodes, cases, bins and B2B ordering.', '{"inventory":{"allocation":"location_priority"}}'),
  ('grocery', 'Grocery store', 'Pack size, weight, freshness and fast local fulfillment.', '{"catalog":{"variantAxes":["pack_size"]}}'),
  ('music', 'Music and audio store', 'Instruments and audio products with finish and connectivity variants.', '{"catalog":{"variantAxes":["finish"]}}');

INSERT INTO core.archetype_features (archetype_code, feature_key, enabled, value) VALUES
  ('bookstore', 'catalog.typed_attributes', true, '{"attributes":["isbn","author","publisher","language","format","publication_date"]}'),
  ('bookstore', 'catalog.variants', true, '{"axes":["format"]}'),
  ('sports', 'catalog.typed_attributes', true, '{"attributes":["sport","material","gender","care"]}'),
  ('sports', 'catalog.variants', true, '{"axes":["size","colour"]}'),
  ('warehouse', 'inventory.multi_location', true, NULL),
  ('warehouse', 'warehouse.bin_tracking', true, NULL),
  ('warehouse', 'b2b.enabled', true, NULL),
  ('warehouse', 'catalog.typed_attributes', true, '{"attributes":["barcode","unit_of_measure","case_size","dimensions"]}'),
  ('grocery', 'catalog.typed_attributes', true, '{"attributes":["weight","pack_size","country_of_origin","shelf_life","storage"]}'),
  ('grocery', 'catalog.variants', true, '{"axes":["pack_size"]}'),
  ('music', 'catalog.typed_attributes', true, '{"attributes":["instrument_type","finish","connectivity"]}'),
  ('music', 'catalog.variants', true, '{"axes":["finish"]}');

INSERT INTO integration.provider_catalog (code, integration_type, name, capabilities) VALUES
  ('payment.demo', 'payment', 'Demo payment adapter', '["capture"]'),
  ('payment.http', 'payment', 'Generic HTTP payment adapter', '["authorize", "capture", "refund", "status"]'),
  ('notification.http', 'notification', 'Generic HTTP notification adapter', '["email", "sms", "push", "whatsapp", "delivery_receipts"]'),
  ('hosting.docker', 'hosting', 'Docker Compose hosting', '["web", "api", "database"]'),
  ('hosting.http', 'hosting', 'Generic deployment webhook', '["deploy", "rollback", "status"]'),
  ('shipping.http', 'shipping', 'Generic carrier adapter', '["rates", "labels", "tracking"]');

-- Default tenant mirrors the Penpot primary flow. IDs are stable for local development.
INSERT INTO core.stores (
  id, code, name, legal_name, vertical, status, support_email, support_phone, gstin, invoice_prefix
) VALUES (
  '00000000-0000-4000-8000-000000000001', 'stride', 'Stride', 'Stride Running Co.',
  'sports', 'active', 'help@stride.example', '+911204567890', '09ABCDE1234F1Z5', 'ST-2026-'
);

INSERT INTO core.store_features (store_id, feature_key, enabled, value)
SELECT '00000000-0000-4000-8000-000000000001', key, true, NULL
FROM core.feature_definitions
WHERE default_value = 'true'::jsonb;

INSERT INTO core.store_features (store_id, feature_key, enabled, value) VALUES
  ('00000000-0000-4000-8000-000000000001', 'inventory.multi_location', true, NULL),
  ('00000000-0000-4000-8000-000000000001', 'inventory.reservations', true, '"payment_success"'),
  ('00000000-0000-4000-8000-000000000001', 'checkout.cod', true, NULL),
  ('00000000-0000-4000-8000-000000000001', 'notifications.whatsapp', true, NULL)
ON CONFLICT (store_id, feature_key) DO UPDATE SET enabled = EXCLUDED.enabled, value = EXCLUDED.value;

INSERT INTO core.store_settings (store_id, namespace, key, value, is_public) VALUES
  ('00000000-0000-4000-8000-000000000001', 'shipping', 'free_delivery_over_minor', '199900', true),
  ('00000000-0000-4000-8000-000000000001', 'shipping', 'return_window_days', '7', true),
  ('00000000-0000-4000-8000-000000000001', 'tax', 'prices_include_tax', 'true', true),
  ('00000000-0000-4000-8000-000000000001', 'checkout', 'inventory_reservation_stage', '"payment_success"', false);

INSERT INTO core.themes (id, store_id, code, name, status, version, is_active, published_at) VALUES
  ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001',
   'stride', 'Stride', 'published', 1, true, now()),
  ('00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000001',
   'resonance', 'Resonance', 'published', 1, false, now()),
  ('00000000-0000-4000-8000-000000000103', '00000000-0000-4000-8000-000000000001',
   'freshcart', 'FreshCart', 'published', 1, false, now());

INSERT INTO core.theme_tokens (theme_id, token_key, token_type, value) VALUES
  ('00000000-0000-4000-8000-000000000101', 'color.primary', 'color', '"#C5F35B"'),
  ('00000000-0000-4000-8000-000000000101', 'color.secondary', 'color', '"#17221A"'),
  ('00000000-0000-4000-8000-000000000101', 'color.accent', 'color', '"#C5F35B"'),
  ('00000000-0000-4000-8000-000000000101', 'color.surface', 'color', '"#FFFFFF"'),
  ('00000000-0000-4000-8000-000000000101', 'color.background', 'color', '"#F5F6F2"'),
  ('00000000-0000-4000-8000-000000000101', 'color.text', 'color', '"#17221A"'),
  ('00000000-0000-4000-8000-000000000101', 'color.muted', 'color', '"#536052"'),
  ('00000000-0000-4000-8000-000000000101', 'color.border', 'color', '"#C8CFC4"'),
  ('00000000-0000-4000-8000-000000000101', 'color.success', 'color', '"#276238"'),
  ('00000000-0000-4000-8000-000000000101', 'color.warning', 'color', '"#805000"'),
  ('00000000-0000-4000-8000-000000000101', 'color.error', 'color', '"#B52D35"'),
  ('00000000-0000-4000-8000-000000000101', 'color.info', 'color', '"#275D96"'),
  ('00000000-0000-4000-8000-000000000101', 'color.soft', 'color', '"#EAF0E4"'),
  ('00000000-0000-4000-8000-000000000101', 'color.onPrimary', 'color', '"#17221A"'),
  ('00000000-0000-4000-8000-000000000101', 'color.inverse', 'color', '"#FFFFFF"'),
  ('00000000-0000-4000-8000-000000000101', 'color.hero', 'color', '"#17221A"'),
  ('00000000-0000-4000-8000-000000000101', 'type.display.family', 'font_family', '"Barlow Condensed"'),
  ('00000000-0000-4000-8000-000000000101', 'type.body.family', 'font_family', '"Inter"'),
  ('00000000-0000-4000-8000-000000000101', 'type.body.size', 'font_size', '16'),
  ('00000000-0000-4000-8000-000000000101', 'type.body.line_height', 'line_height', '24'),
  ('00000000-0000-4000-8000-000000000101', 'card.radius', 'radius', '12'),
  ('00000000-0000-4000-8000-000000000102', 'color.primary', 'color', '"#C4AEFF"'),
  ('00000000-0000-4000-8000-000000000102', 'color.secondary', 'color', '"#272039"'),
  ('00000000-0000-4000-8000-000000000102', 'color.accent', 'color', '"#C4AEFF"'),
  ('00000000-0000-4000-8000-000000000102', 'color.surface', 'color', '"#211B30"'),
  ('00000000-0000-4000-8000-000000000102', 'color.background', 'color', '"#15111F"'),
  ('00000000-0000-4000-8000-000000000102', 'color.text', 'color', '"#FAF7FF"'),
  ('00000000-0000-4000-8000-000000000102', 'color.muted', 'color', '"#BDB3CE"'),
  ('00000000-0000-4000-8000-000000000102', 'color.border', 'color', '"#655873"'),
  ('00000000-0000-4000-8000-000000000102', 'color.success', 'color', '"#93E3AC"'),
  ('00000000-0000-4000-8000-000000000102', 'color.warning', 'color', '"#F4CC7A"'),
  ('00000000-0000-4000-8000-000000000102', 'color.error', 'color', '"#FFA1AE"'),
  ('00000000-0000-4000-8000-000000000102', 'color.info', 'color', '"#A6C9FF"'),
  ('00000000-0000-4000-8000-000000000102', 'color.soft', 'color', '"#30263F"'),
  ('00000000-0000-4000-8000-000000000102', 'color.onPrimary', 'color', '"#211431"'),
  ('00000000-0000-4000-8000-000000000102', 'color.inverse', 'color', '"#FFFFFF"'),
  ('00000000-0000-4000-8000-000000000102', 'color.hero', 'color', '"#211B30"'),
  ('00000000-0000-4000-8000-000000000102', 'type.display.family', 'font_family', '"Space Grotesk"'),
  ('00000000-0000-4000-8000-000000000102', 'type.body.family', 'font_family', '"Inter"'),
  ('00000000-0000-4000-8000-000000000102', 'type.body.size', 'font_size', '16'),
  ('00000000-0000-4000-8000-000000000102', 'type.body.line_height', 'line_height', '24'),
  ('00000000-0000-4000-8000-000000000103', 'color.primary', 'color', '"#176140"'),
  ('00000000-0000-4000-8000-000000000103', 'color.secondary', 'color', '"#F6CE57"'),
  ('00000000-0000-4000-8000-000000000103', 'color.accent', 'color', '"#F6CE57"'),
  ('00000000-0000-4000-8000-000000000103', 'color.surface', 'color', '"#FFFFFF"'),
  ('00000000-0000-4000-8000-000000000103', 'color.background', 'color', '"#FAFBF3"'),
  ('00000000-0000-4000-8000-000000000103', 'color.text', 'color', '"#163D2A"'),
  ('00000000-0000-4000-8000-000000000103', 'color.muted', 'color', '"#52694F"'),
  ('00000000-0000-4000-8000-000000000103', 'color.border', 'color', '"#B9CAB7"'),
  ('00000000-0000-4000-8000-000000000103', 'color.success', 'color', '"#176140"'),
  ('00000000-0000-4000-8000-000000000103', 'color.warning', 'color', '"#805000"'),
  ('00000000-0000-4000-8000-000000000103', 'color.error', 'color', '"#B52D35"'),
  ('00000000-0000-4000-8000-000000000103', 'color.info', 'color', '"#275D96"'),
  ('00000000-0000-4000-8000-000000000103', 'color.soft', 'color', '"#EDF3DE"'),
  ('00000000-0000-4000-8000-000000000103', 'color.onPrimary', 'color', '"#FFFFFF"'),
  ('00000000-0000-4000-8000-000000000103', 'color.inverse', 'color', '"#FFFFFF"'),
  ('00000000-0000-4000-8000-000000000103', 'color.hero', 'color', '"#163D2A"'),
  ('00000000-0000-4000-8000-000000000103', 'type.display.family', 'font_family', '"Plus Jakarta Sans"'),
  ('00000000-0000-4000-8000-000000000103', 'type.body.family', 'font_family', '"Inter"'),
  ('00000000-0000-4000-8000-000000000103', 'type.body.size', 'font_size', '16'),
  ('00000000-0000-4000-8000-000000000103', 'type.body.line_height', 'line_height', '24');

INSERT INTO core.content_entries (store_id, content_key, content_type, value, status, published_at) VALUES
  ('00000000-0000-4000-8000-000000000001', 'announcement.free_shipping', 'text', '"Your next favourite is here. Free shipping over ₹1,999."', 'published', now()),
  ('00000000-0000-4000-8000-000000000001', 'home.hero.eyebrow', 'text', '"THE EVERYDAY COLLECTION / 26"', 'published', now()),
  ('00000000-0000-4000-8000-000000000001', 'home.hero.title', 'text', '"FIND YOUR NEXT STRIDE."', 'published', now()),
  ('00000000-0000-4000-8000-000000000001', 'home.hero.body', 'text', '"Built for early starts, personal bests and everything in between."', 'published', now()),
  ('00000000-0000-4000-8000-000000000001', 'home.hero.cta', 'text', '"Explore collection"', 'published', now());

INSERT INTO integration.store_integrations (
  id, store_id, provider_code, name, status, priority, is_default, config
) VALUES
  ('00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000001',
   'payment.demo', 'Local demo payments', 'test', 100, true, '{"mode":"test"}'),
  ('00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000001',
   'notification.http', 'Default notification webhook', 'disabled', 100, true, '{"timeoutMs":5000,"maxAttempts":8}'),
  ('00000000-0000-4000-8000-000000000203', '00000000-0000-4000-8000-000000000001',
   'hosting.docker', 'Local Docker Compose', 'active', 100, true, '{"webPort":4200,"apiPort":3000}');

INSERT INTO inventory.locations (
  id, store_id, code, name, location_type, is_fulfillment_enabled
) VALUES
  ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000001',
   'noida-main', 'Noida Main', 'warehouse', true),
  ('00000000-0000-4000-8000-000000000302', '00000000-0000-4000-8000-000000000001',
   'warehouse-2', 'Warehouse 2', 'warehouse', true);

INSERT INTO pricing.price_lists (
  id, store_id, code, name, currency, is_default
) VALUES (
  '00000000-0000-4000-8000-000000000401', '00000000-0000-4000-8000-000000000001',
  'inr-retail', 'INR Retail', 'INR', true
);

-- Penpot Stride catalogue seed used by local API and storefront development.
INSERT INTO catalog.categories (id,store_id,name,slug,position) VALUES
  ('00000000-0000-4000-8000-000000000501','00000000-0000-4000-8000-000000000001','Running','running',10),
  ('00000000-0000-4000-8000-000000000502','00000000-0000-4000-8000-000000000001','Training','training',20),
  ('00000000-0000-4000-8000-000000000503','00000000-0000-4000-8000-000000000001','Outdoor','outdoor',30);

INSERT INTO catalog.products (id,store_id,name,slug,short_description,description,status,published_at) VALUES
  ('00000000-0000-4000-8000-000000000601','00000000-0000-4000-8000-000000000001','Velocity Runner','velocity-runner','Lightweight everyday running shoe','Lightweight cushioning, a breathable mesh upper and a grippy outsole.','active',now()),
  ('00000000-0000-4000-8000-000000000602','00000000-0000-4000-8000-000000000001','Velocity Runner Pro','velocity-runner-pro','Performance running shoe','Responsive cushioning for faster training and race day.','active',now()),
  ('00000000-0000-4000-8000-000000000603','00000000-0000-4000-8000-000000000001','Essential Training Tee','essential-training-tee','Breathable training basic','A soft, breathable everyday training tee.','active',now()),
  ('00000000-0000-4000-8000-000000000604','00000000-0000-4000-8000-000000000001','Trail Daypack 20L','trail-daypack-20l','Compact trail daypack','A durable 20 litre pack for day hikes and daily commutes.','active',now());

INSERT INTO catalog.product_categories(store_id,product_id,category_id,is_primary) VALUES
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000601','00000000-0000-4000-8000-000000000501',true),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000602','00000000-0000-4000-8000-000000000501',true),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000603','00000000-0000-4000-8000-000000000502',true),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000604','00000000-0000-4000-8000-000000000503',true);

INSERT INTO catalog.product_variants(id,store_id,product_id,sku,title,is_default,metadata) VALUES
  ('00000000-0000-4000-8000-000000000701','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000601','VR-CR-08','Coral / UK 8',true,'{"colour":"Coral","size":"UK 8"}'),
  ('00000000-0000-4000-8000-000000000702','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000602','VP-FL-09','Flame red / UK 9',true,'{"colour":"Flame red","size":"UK 9"}'),
  ('00000000-0000-4000-8000-000000000703','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000603','ET-WH-M','Cloud white / M',true,'{"colour":"Cloud white","size":"M"}'),
  ('00000000-0000-4000-8000-000000000704','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000604','TD-FR-20','Forest / 20 litre',true,'{"colour":"Forest","capacity":"20 litre"}');

INSERT INTO pricing.variant_prices(store_id,price_list_id,variant_id,amount_minor,compare_at_minor) VALUES
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000701',349900,429900),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000702',429900,NULL),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000703',79900,NULL),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000704',189900,NULL);

INSERT INTO inventory.stock_levels(store_id,location_id,variant_id,on_hand,reorder_point) VALUES
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000701',15,8),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000302','00000000-0000-4000-8000-000000000702',11,5),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000703',42,12),
  ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000704',16,5);

INSERT INTO sales.shipping_methods (
  store_id, code, name, service_level, price_minor, free_over_minor, min_delivery_days, max_delivery_days
) VALUES
  ('00000000-0000-4000-8000-000000000001', 'standard', 'Standard delivery', 'standard', 0, 199900, 3, 5),
  ('00000000-0000-4000-8000-000000000001', 'express', 'Express delivery', 'express', 9900, NULL, 1, 2);

INSERT INTO iam.permissions (key, description) VALUES
  ('orders.view', 'View tenant orders'),
  ('orders.fulfill', 'Pack and ship orders'),
  ('orders.cancel', 'Cancel orders'),
  ('orders.refund', 'Issue refunds'),
  ('catalog.view', 'View catalogue'),
  ('catalog.manage', 'Create and publish catalogue records'),
  ('inventory.view', 'View inventory'),
  ('inventory.adjust', 'Adjust inventory'),
  ('customers.view', 'View customer profiles'),
  ('payments.view', 'View transactions'),
  ('payments.manage', 'Manage gateways and refunds'),
  ('notifications.manage', 'Manage templates and delivery logs'),
  ('theme.manage', 'Manage theme, content and branding'),
  ('settings.manage', 'Manage tenant settings'),
  ('team.manage', 'Manage tenant members and roles'),
  ('exports.run', 'Export tenant data');

COMMIT;
