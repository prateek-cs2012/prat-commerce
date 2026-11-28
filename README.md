# Prat Commerce

A configurable commerce backend built with NestJS and PostgreSQL. One database
model supports bookstore, sports-store, warehouse, grocery, music, and general
retail configurations through store features, settings, content, theme tokens,
and provider integrations.

The backend was rebuilt from scratch. Its only supported HTTP contract is
`/api/v1`; the existing Angular and Flutter clients still target the retired API
and are intentionally not started as part of the backend workflow.

## Start PostgreSQL and the API

1. Copy `.env.example` to `.env` and replace the example database and admin
   passwords.
2. Build and start the backend:

   ```sh
   docker compose build api
   docker compose up -d postgres admin-init api
   ```

3. Verify it:

   ```sh
   curl --fail http://localhost:3000/api/v1/health
   docker compose ps
   ```

4. Open the applications:

   - Storefront: `http://localhost:4200`
   - Swagger UI: `http://localhost:3000/api/docs`
   - OpenAPI JSON: `http://localhost:3000/api/docs/openapi.json`

`admin-init` creates the configured owner account idempotently. PostgreSQL is
private to the Docker network and persists in the `postgres_data` volume.

## API conventions

- Base URL: `http://localhost:3000/api/v1`
- Store selection: `X-Store-Code: stride` (defaults to `STORE_CODE` or `stride`)
- Authentication: `Authorization: Bearer <session-token>`
- Guest order access: `X-Order-Token: <token-returned-at-order-creation>`
- Order creation requires `Idempotency-Key`.
- Monetary values are integer minor units in requests. PostgreSQL `bigint`
  values are serialized as decimal strings to avoid precision loss.

See [docs/api.md](docs/api.md) for the complete endpoint map and checkout
contract. See [docs/database-model.md](docs/database-model.md) for schema and
configuration design.

Set `SWAGGER_ENABLED=false` to disable the Swagger UI and raw OpenAPI endpoints
in an environment where API documentation should not be publicly reachable.

## Product images

Product image APIs store private objects in S3 and return short-lived signed read
URLs. Configure `S3_BUCKET` and `AWS_REGION`; in AWS, use an IAM task or instance
role instead of static access keys. Optional `S3_KMS_KEY_ID` enables KMS encryption,
and `S3_ENDPOINT` plus `S3_FORCE_PATH_STYLE=true` supports local S3-compatible
development services.

Uploads accept JPEG, PNG, or WebP files up to 15 MiB. The API invokes system
`libvips` utilities to validate, autorotate, strip metadata, and produce WebP
`original`, `thumbnail` (up to 480 px), and `full` (up to 2000 px) renditions.
Node coordinates the process and S3 calls but does not decode or resize pixels.

Existing databases must apply `api/migrations/002_product_image_storage.sql`.
Fresh Docker volumes apply it automatically after the baseline schema.

## Provider integrations

Payment, notification, hosting, and shipping providers are selected using
`integration.store_integrations`; provider-specific settings are JSON config
and secret references rather than columns in commerce tables.

`payment.demo` captures and refunds locally. `payment.http` calls the configured
`endpoint` and `refundEndpoint`, sending an idempotency header and optional
`PAYMENT_API_TOKEN`. Notification HTTP adapters are processed asynchronously
from `notification.messages`, so provider latency does not block checkout.

## Recreate the database

`api/schema.sql` is destructive by design: it drops the previous application
schemas and creates the new model and seed configuration. The live database was
already migrated. To initialize a disposable empty Docker volume from scratch:

```sh
docker compose down --volumes
docker compose up -d postgres admin-init api
```

Do not run that command against a database whose data must be retained.
