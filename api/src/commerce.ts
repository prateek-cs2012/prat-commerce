import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { pool } from './db';
import { Actor, opaqueHash, Store } from './security';

export async function loadCart(storeId: string, cartId: string) {
  const { rows: [cart] } = await pool.query(`
    SELECT c.*,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',ci.id,'variantId',v.id,'productId',p.id,'productName',p.name,'variantName',v.title,
        'sku',v.sku,'quantity',ci.quantity,'unitPriceMinor',ci.unit_price_minor,
        'lineTotalMinor',ci.quantity*ci.unit_price_minor
      ) ORDER BY ci.added_at) FROM sales.cart_items ci
        JOIN catalog.product_variants v ON v.id=ci.variant_id
        JOIN catalog.products p ON p.id=v.product_id
        WHERE ci.cart_id=c.id),'[]'::jsonb) AS items,
      COALESCE((SELECT sum(ci.quantity*ci.unit_price_minor) FROM sales.cart_items ci WHERE ci.cart_id=c.id),0)::bigint AS subtotal_minor
    FROM sales.carts c WHERE c.id=$1 AND c.store_id=$2
  `, [cartId, storeId]);
  if (!cart) throw new NotFoundException('Cart not found');
  return cart;
}

export async function loadOrder(storeId: string, orderId: string, client: PoolClient | typeof pool = pool) {
  const { rows: [order] } = await client.query(`
    SELECT o.*,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',oi.id,'productId',oi.product_id,'variantId',oi.variant_id,'sku',oi.sku,
        'productName',oi.product_name,'variantName',oi.variant_name,'quantity',oi.quantity,
        'unitPriceMinor',oi.unit_price_minor,'discountMinor',oi.discount_minor,
        'taxMinor',oi.tax_minor,'lineTotalMinor',oi.line_total_minor,'attributes',oi.attributes_snapshot
      ) ORDER BY oi.id) FROM sales.order_items oi WHERE oi.order_id=o.id),'[]'::jsonb) AS items,
      COALESCE((SELECT jsonb_object_agg(oa.address_type,jsonb_build_object(
        'recipientName',oa.recipient_name,'phone',oa.phone,'line1',oa.line1,'line2',oa.line2,
        'city',oa.city,'state',oa.state,'postalCode',oa.postal_code,'countryCode',oa.country_code
      )) FROM sales.order_addresses oa WHERE oa.order_id=o.id),'{}'::jsonb) AS addresses,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',p.id,'provider',p.provider,'method',p.method,'amountMinor',p.amount_minor,
        'status',p.status,'createdAt',p.created_at,'capturedAt',p.captured_at
      ) ORDER BY p.created_at) FROM sales.payments p WHERE p.order_id=o.id),'[]'::jsonb) AS payments,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',s.id,'carrier',s.carrier,'trackingNumber',s.tracking_number,'trackingUrl',s.tracking_url,
        'status',s.status,'estimatedDeliveryAt',s.estimated_delivery_at,'shippedAt',s.shipped_at,'deliveredAt',s.delivered_at
      )) FROM sales.fulfillments f JOIN sales.shipments s ON s.fulfillment_id=f.id WHERE f.order_id=o.id),'[]'::jsonb) AS shipments,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',r.id,'returnNumber',r.return_number,'reason',r.reason,'status',r.status,'requestedAt',r.requested_at,'resolvedAt',r.resolved_at
      ) ORDER BY r.requested_at DESC) FROM sales.returns r WHERE r.order_id=o.id),'[]'::jsonb) AS returns
    FROM sales.orders o WHERE o.id=$1 AND o.store_id=$2
  `, [orderId, storeId]);
  if (!order) throw new NotFoundException('Order not found');
  return order;
}

export function assertOrderAccess(order: Record<string, unknown>, actor: Actor | null, orderToken?: string) {
  if (actor && (actor.id === order.user_id || actor.role !== 'customer')) return;
  const metadata = order.metadata as Record<string, unknown> | undefined;
  if (orderToken && metadata?.accessTokenHash === opaqueHash(orderToken)) return;
  throw new ForbiddenException('Order access denied');
}

export async function paymentAdapter(store: Store) {
  const { rows: [adapter] } = await pool.query(`
    SELECT si.id,si.provider_code,si.config,si.secret_reference
    FROM integration.store_integrations si
    JOIN integration.provider_catalog pc ON pc.code=si.provider_code
    WHERE si.store_id=$1 AND pc.integration_type='payment' AND si.status IN ('active','test')
    ORDER BY si.is_default DESC,si.priority LIMIT 1
  `, [store.id]);
  if (!adapter) throw new NotFoundException('No payment integration is configured');
  return adapter;
}
