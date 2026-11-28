import { readFileSync } from 'node:fs';

const env = Object.fromEntries(readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split(/\r?\n/)
  .filter(line => line && !line.startsWith('#') && line.includes('='))
  .map(line => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  }));

const base = `http://127.0.0.1:${env.API_PORT || 3000}/api/v1`;
const storeHeaders = { 'X-Store-Code': env.STORE_CODE || 'stride' };

async function request(path, { method = 'GET', headers = {}, body, expected = 200 } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...storeHeaders, ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => null);
  if (response.status !== expected) {
    throw new Error(`${method} ${path}: expected ${expected}, received ${response.status}: ${JSON.stringify(payload)}`);
  }
  return payload;
}

const stamp = Date.now().toString(36);
const health = await request('/health');
const products = await request('/products');
if (!products.items.length) throw new Error('Seed catalogue is empty');
const product = await request(`/products/${products.items[0].slug}`);
const variant = product.variants.find(item => item.isDefault) || product.variants[0];

const cart = await request('/carts', { method: 'POST', body: { anonymousId: `smoke-${stamp}` }, expected: 201 });
await request(`/carts/${cart.id}/items`, {
  method: 'POST', body: { variantId: variant.id, quantity: 1 }, expected: 201,
});
const rejected = await request(`/carts/${cart.id}/items`, {
  method: 'POST', body: { variantId: variant.id, quantity: Number(variant.available) }, expected: 409,
});
if (!String(rejected.message).includes('unavailable')) throw new Error('Stock overrun was not rejected correctly');
const shipping = await request(`/carts/${cart.id}/shipping-options`);
if (!shipping.length) throw new Error('No shipping method is configured');

const orderBody = {
  cartId: cart.id,
  shippingMethodId: shipping[0].id,
  customer: { email: `smoke-${stamp}@example.com`, phone: '+919999999999' },
  shippingAddress: {
    recipientName: 'Smoke Test', phone: '+919999999999', line1: '1 Market Road', city: 'Bengaluru',
    state: 'Karnataka', postalCode: '560001', countryCode: 'IN',
  },
};
const orderHeaders = { 'Idempotency-Key': `smoke-order-${stamp}` };
const order = await request('/orders', { method: 'POST', headers: orderHeaders, body: orderBody, expected: 201 });
if (!order.orderAccessToken) throw new Error('Guest order token was not issued');
const repeated = await request('/orders', { method: 'POST', headers: orderHeaders, body: orderBody, expected: 201 });
if (repeated.id !== order.id || repeated.orderAccessToken) throw new Error('Order idempotency contract failed');
const guestHeaders = { 'X-Order-Token': order.orderAccessToken };
const paid = await request(`/orders/${order.id}/payments`, {
  method: 'POST', headers: guestHeaders, body: { method: 'upi' }, expected: 201,
});
if (paid.payment_status !== 'paid') throw new Error('Demo capture did not mark the order paid');
await request(`/orders/${order.id}/invoice`, { headers: guestHeaders });

const login = await request('/auth/login', {
  method: 'POST', body: { email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD }, expected: 201,
});
const admin = { Authorization: `Bearer ${login.token}` };
await request('/admin/dashboard', { headers: admin });
await request('/admin/inventory', { headers: admin });
await request('/admin/themes', { headers: admin });
await request('/admin/integrations', { headers: admin });
await request(`/admin/orders/${order.id}/transitions`, { method: 'POST', headers: admin, body: { status: 'packing' }, expected: 201 });
await request(`/admin/orders/${order.id}/transitions`, { method: 'POST', headers: admin, body: { status: 'packed' }, expected: 201 });
const shipment = await request(`/admin/orders/${order.id}/shipments`, {
  method: 'POST', headers: admin, body: { carrier: 'smoke-carrier', trackingNumber: `SMOKE-${stamp}` }, expected: 201,
});
if (shipment.status !== 'in_transit') throw new Error('Shipment was not created');
await request(`/admin/orders/${order.id}/transitions`, { method: 'POST', headers: admin, body: { status: 'delivered' }, expected: 201 });

const returned = await request(`/orders/${order.id}/returns`, {
  method: 'POST', headers: guestHeaders,
  body: { reason: 'Smoke-test return', items: [{ orderItemId: order.items[0].id, quantity: 1, resolution: 'refund' }] },
  expected: 201,
});
await request(`/admin/returns/${returned.id}/transitions`, { method: 'POST', headers: admin, body: { status: 'approved' }, expected: 201 });
await request(`/admin/returns/${returned.id}/transitions`, { method: 'POST', headers: admin, body: { status: 'received' }, expected: 201 });
const payment = paid.payments.find(item => item.status === 'captured');
const refund = await request(`/admin/payments/${payment.id}/refunds`, {
  method: 'POST', headers: admin, body: { amountMinor: Number(payment.amountMinor), reason: 'Smoke-test refund' }, expected: 201,
});
if (refund.status !== 'succeeded') throw new Error('Demo refund did not succeed');

await request('/products/not-a-real-product', { expected: 404 });
console.log(JSON.stringify({
  health: health.status,
  catalogueProducts: products.items.length,
  stockGuard: 'passed',
  idempotency: 'passed',
  payment: paid.payment_status,
  shipment: shipment.status,
  return: 'received',
  refund: refund.status,
  admin: 'authorized',
}));
