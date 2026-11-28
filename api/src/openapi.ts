import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

type JsonSchema = Record<string, unknown>;
type Operation = {
  operationId?: string;
  summary?: string;
  parameters?: Array<Record<string, unknown>>;
  requestBody?: Record<string, unknown>;
  responses?: Record<string, unknown>;
  security?: Array<Record<string, string[]>>;
};

const text = (description?: string): JsonSchema => ({ type: 'string', ...(description ? { description } : {}) });
const uuid = (description?: string): JsonSchema => ({ type: 'string', format: 'uuid', ...(description ? { description } : {}) });
const integer = (description?: string, minimum = 0): JsonSchema => ({ type: 'integer', minimum, ...(description ? { description } : {}) });
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object', properties, additionalProperties: false, ...(required.length ? { required } : {}),
});

const schemas: Record<string, JsonSchema> = {
  Error: object({ statusCode: integer(), message: text(), error: text() }, ['statusCode', 'message']),
  Register: object({ email: { type: 'string', format: 'email' }, password: { type: 'string', format: 'password', minLength: 12 }, fullName: text(), phone: text() }, ['email', 'password', 'fullName']),
  Login: object({ email: { type: 'string', format: 'email' }, password: { type: 'string', format: 'password' } }, ['email', 'password']),
  AccountUpdate: object({ fullName: text(), phone: text() }),
  AddressCreate: object({ label: text(), recipientName: text(), phone: text(), line1: text(), line2: text(), city: text(), state: text(), postalCode: text(), countryCode: { type: 'string', minLength: 2, maxLength: 2 }, isDefault: { type: 'boolean' } }, ['recipientName', 'phone', 'line1', 'city', 'postalCode']),
  PreferenceUpdate: object({ preference: object({ purpose: { type: 'string', enum: ['transactional', 'marketing'] }, channel: { type: 'string', enum: ['email', 'sms', 'push', 'whatsapp'] }, status: { type: 'string', enum: ['granted', 'denied', 'withdrawn'] } }, ['purpose', 'channel', 'status']) }, ['preference']),
  DeviceRegistration: object({ platform: { type: 'string', enum: ['ios', 'android', 'web'] } }, ['platform']),
  CartCreate: object({ anonymousId: text('Required when no bearer session is supplied.') }),
  CartItemAdd: object({ variantId: uuid(), quantity: integer(undefined, 1) }, ['variantId', 'quantity']),
  CartItemUpdate: object({ quantity: integer(undefined, 1) }, ['quantity']),
  OrderCreate: object({
    cartId: uuid(), shippingMethodId: uuid(),
    customer: object({ email: { type: 'string', format: 'email' }, phone: text() }, ['email', 'phone']),
    shippingAddress: object({ recipientName: text(), phone: text(), line1: text(), line2: text(), city: text(), state: text(), postalCode: text(), countryCode: { type: 'string', example: 'IN' } }, ['recipientName', 'phone', 'line1', 'city', 'postalCode']),
  }, ['cartId', 'shippingMethodId', 'customer', 'shippingAddress']),
  PaymentCapture: object({ method: { type: 'string', enum: ['upi', 'card', 'wallet', 'net_banking', 'cod'] } }, ['method']),
  Cancellation: object({ reason: text() }, ['reason']),
  ReturnRequest: object({ reason: text(), items: { type: 'array', minItems: 1, items: object({ orderItemId: uuid(), quantity: integer(undefined, 1), resolution: { type: 'string', enum: ['refund', 'replacement', 'store_credit'] } }, ['orderItemId', 'quantity']) } }, ['reason', 'items']),
  CategoryCreate: object({ parentId: uuid(), name: text(), slug: text(), description: text(), position: integer() }, ['name', 'slug']),
  ProductCreate: object({
    name: text(), slug: text(), shortDescription: text(), description: text(), status: { type: 'string', enum: ['draft', 'active', 'archived'] }, categoryIds: { type: 'array', items: uuid() }, locationId: uuid(), reorderPoint: integer(),
    variants: { type: 'array', minItems: 1, items: object({ sku: text(), title: text(), barcode: text(), priceMinor: integer('Price in the currency minor unit.'), compareAtMinor: integer(), stock: integer(), isDefault: { type: 'boolean' }, metadata: { type: 'object', additionalProperties: true } }, ['sku', 'title', 'priceMinor']) },
  }, ['name', 'slug', 'variants']),
  ProductUpdate: object({ name: text(), shortDescription: text(), description: text(), status: { type: 'string', enum: ['draft', 'active', 'archived'] } }),
  ProductImageUpdate: object({ altText: text(), position: integer(), variantId: { oneOf: [uuid(), { type: 'null' }] } }),
  InventoryAdjustment: object({ locationId: uuid(), variantId: uuid(), delta: { type: 'integer' }, reason: text(), reference: text() }, ['locationId', 'variantId', 'delta', 'reason']),
  FulfillmentTransition: object({ status: { type: 'string', enum: ['confirmed', 'packing', 'packed', 'shipped', 'delivered'] } }, ['status']),
  ShipmentCreate: object({ carrier: text(), trackingNumber: text(), trackingUrl: { type: 'string', format: 'uri' }, estimatedDeliveryAt: { type: 'string', format: 'date-time' } }, ['carrier']),
  ReturnTransition: object({ status: { type: 'string', enum: ['approved', 'received', 'rejected', 'cancelled'] } }, ['status']),
  RefundCreate: object({ amountMinor: integer('Refund in the currency minor unit.', 1), reason: text() }, ['amountMinor', 'reason']),
  IntegrationUpdate: object({ status: { type: 'string', enum: ['disabled', 'test', 'active', 'error'] }, config: { type: 'object', additionalProperties: true }, secretReference: text() }),
  ThemeToken: object({ type: { type: 'string', enum: ['color', 'font_family', 'font_size', 'font_weight', 'line_height', 'letter_spacing', 'spacing', 'radius', 'shadow', 'dimension', 'number', 'string'] }, value: {} }, ['type', 'value']),
  ContentEntry: object({ locale: text(), channel: { type: 'string', enum: ['all', 'web', 'mobile', 'admin', 'email', 'sms', 'push', 'whatsapp'] }, type: { type: 'string', enum: ['text', 'rich_text', 'image', 'link', 'json'] }, value: {} }, ['type', 'value']),
  NotificationTemplate: object({ locale: text(), subject: text(), body: text(), dataContract: { type: 'object', additionalProperties: true } }, ['body']),
  SettingUpdate: object({ value: {}, isPublic: { type: 'boolean' } }, ['value']),
};

const bodies: Record<string, string> = {
  'post /api/v1/auth/register': 'Register', 'post /api/v1/auth/login': 'Login',
  'patch /api/v1/account': 'AccountUpdate', 'post /api/v1/account/addresses': 'AddressCreate',
  'put /api/v1/account/preferences': 'PreferenceUpdate', 'put /api/v1/account/devices/{token}': 'DeviceRegistration',
  'post /api/v1/carts': 'CartCreate', 'post /api/v1/carts/{id}/items': 'CartItemAdd',
  'patch /api/v1/carts/{id}/items/{itemId}': 'CartItemUpdate', 'post /api/v1/orders': 'OrderCreate',
  'post /api/v1/orders/{id}/payments': 'PaymentCapture', 'post /api/v1/orders/{id}/cancellation': 'Cancellation',
  'post /api/v1/orders/{id}/returns': 'ReturnRequest', 'post /api/v1/admin/categories': 'CategoryCreate',
  'post /api/v1/admin/products': 'ProductCreate', 'patch /api/v1/admin/products/{id}': 'ProductUpdate',
  'patch /api/v1/admin/products/{productId}/images/{imageId}': 'ProductImageUpdate',
  'post /api/v1/admin/inventory/adjustments': 'InventoryAdjustment', 'post /api/v1/admin/orders/{id}/transitions': 'FulfillmentTransition',
  'post /api/v1/admin/orders/{id}/shipments': 'ShipmentCreate', 'post /api/v1/admin/returns/{id}/transitions': 'ReturnTransition',
  'post /api/v1/admin/payments/{id}/refunds': 'RefundCreate', 'patch /api/v1/admin/integrations/{id}': 'IntegrationUpdate',
  'put /api/v1/admin/themes/{id}/tokens/{key}': 'ThemeToken', 'put /api/v1/admin/content/{key}': 'ContentEntry',
  'put /api/v1/admin/notification-templates/{event}/{channel}': 'NotificationTemplate',
  'put /api/v1/admin/settings/{namespace}/{key}': 'SettingUpdate',
};

function humanize(operationId: string | undefined) {
  const method = operationId?.split('_').at(-1) ?? 'Request';
  return method.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, value => value.toUpperCase());
}

function enhance(document: OpenAPIObject) {
  document.components = document.components ?? {};
  document.components.schemas = { ...(document.components.schemas ?? {}), ...schemas };
  const paths = document.paths as Record<string, Record<string, Operation>>;
  for (const [path, pathItem] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      operation.summary = operation.summary || humanize(operation.operationId);
      operation.parameters = operation.parameters ?? [];
      if (path !== '/api/v1/health' && !operation.parameters.some(parameter => String(parameter.name).toLowerCase() === 'x-store-code')) {
        operation.parameters.push({ name: 'X-Store-Code', in: 'header', required: false, description: 'Tenant store code. Defaults to STORE_CODE or stride.', schema: { type: 'string', example: 'stride' } });
      }
      const schema = bodies[`${method} ${path}`];
      if (schema) operation.requestBody = { required: true, content: { 'application/json': { schema: { $ref: `#/components/schemas/${schema}` } } } };
      if (method === 'post' && path === '/api/v1/orders') {
        operation.parameters.push({ name: 'Idempotency-Key', in: 'header', required: true, description: 'Unique checkout attempt key; retries return the original order.', schema: { type: 'string', maxLength: 128 } });
      }
      if (path.startsWith('/api/v1/admin') || path.startsWith('/api/v1/account')) operation.security = [{ bearerAuth: [] }];
      else if (path === '/api/v1/orders' && method === 'get') operation.security = [{ bearerAuth: [] }];
      else if (path.startsWith('/api/v1/orders/{id}')) operation.security = [{ bearerAuth: [] }, { guestOrderToken: [] }];
      else if (path.startsWith('/api/v1/carts')) operation.security = [{}, { bearerAuth: [] }];
      operation.responses = operation.responses ?? {};
      operation.responses['400'] ??= { description: 'Invalid request', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
      operation.responses['500'] ??= { description: 'Unexpected server error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    }
  }
  return document;
}

export function configureOpenApi(app: INestApplication) {
  if (process.env.SWAGGER_ENABLED === 'false') return;
  const config = new DocumentBuilder()
    .setTitle('Prat Commerce API')
    .setDescription('Store-configurable commerce API. Monetary amounts use integer minor units; PostgreSQL bigint response values are serialized as decimal strings.')
    .setVersion('1.0.0')
    .addServer('/')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'opaque session token', description: 'Token returned by POST /api/v1/auth/login' }, 'bearerAuth')
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-Order-Token', description: 'Guest order access token returned once at order creation.' }, 'guestOrderToken')
    .addTag('Storefront', 'Public store configuration and catalogue')
    .addTag('Authentication', 'Registration and sessions')
    .addTag('Customer account', 'Authenticated profile, address, consent, and device management')
    .addTag('Cart', 'Authenticated and anonymous carts')
    .addTag('Orders', 'Checkout, payment, invoice, cancellation, and returns')
    .addTag('Administration', 'Role-protected commerce operations and store configuration')
    .addTag('Product images', 'S3-backed product image upload, renditions, metadata, replacement, and deletion')
    .build();
  const factory = () => enhance(SwaggerModule.createDocument(app, config, {
    operationIdFactory: (controllerKey, methodKey) => `${controllerKey}_${methodKey}`,
  }));
  SwaggerModule.setup('api/docs', app, factory, {
    jsonDocumentUrl: 'api/docs/openapi.json',
    yamlDocumentUrl: 'api/docs/openapi.yaml',
    customSiteTitle: 'Prat Commerce API',
    swaggerOptions: { persistAuthorization: true, displayRequestDuration: true, filter: true, tryItOutEnabled: true },
  });
}
