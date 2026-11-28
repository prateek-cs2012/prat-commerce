import { Body, ConflictException, Controller, Get, Headers, NotFoundException, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { pool, transaction } from './db';
import { loadOrder } from './commerce';
import { enqueueOrderEvent } from './notifications';
import { refundPayment } from './payments';
import { actor, resolveStore, staffRoles } from './security';
import { array, boolean, Input, integer, object, oneOf, optionalText, slug, text, uuid } from './validation';

const productStatuses = ['draft', 'active', 'archived'] as const;

@Controller('api/v1/admin')
@ApiTags('Administration')
@ApiBearerAuth('bearerAuth')
export class AdminController {
  private async context(code: string | undefined, authorization: string | undefined, roles: readonly string[] = staffRoles) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store, roles);
    return { store, user };
  }

  @Get('dashboard')
  async dashboard(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization);
    const { rows: [metrics] } = await pool.query(`
      SELECT
        COALESCE(sum(total_minor) FILTER (WHERE placed_at>=date_trunc('day',now()) AND payment_status IN ('paid','cod_pending')),0)::bigint AS "salesTodayMinor",
        count(*) FILTER (WHERE placed_at>=date_trunc('day',now()))::integer AS "ordersToday",
        COALESCE(avg(total_minor) FILTER (WHERE payment_status IN ('paid','cod_pending')),0)::bigint AS "averageOrderMinor",
        (SELECT count(*)::integer FROM inventory.stock_levels WHERE store_id=$1 AND available<=reorder_point) AS "lowStockCount"
      FROM sales.orders WHERE store_id=$1
    `, [store.id]);
    const recentOrders = (await pool.query(`
      SELECT id,order_number AS "orderNumber",customer_email AS "customerEmail",total_minor AS "totalMinor",currency,
        payment_status AS "paymentStatus",fulfillment_status AS "fulfillmentStatus",placed_at AS "placedAt"
      FROM sales.orders WHERE store_id=$1 ORDER BY placed_at DESC LIMIT 10
    `, [store.id])).rows;
    const topProducts = (await pool.query(`
      SELECT oi.product_id AS "productId",oi.product_name AS name,sum(oi.quantity)::integer AS "unitsSold"
      FROM sales.order_items oi JOIN sales.orders o ON o.id=oi.order_id
      WHERE o.store_id=$1 AND o.order_status<>'cancelled' GROUP BY oi.product_id,oi.product_name ORDER BY sum(oi.quantity) DESC LIMIT 5
    `, [store.id])).rows;
    return { metrics, recentOrders, topProducts };
  }

  @Get('categories')
  async categories(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    return (await pool.query(`SELECT * FROM catalog.categories WHERE store_id=$1 ORDER BY position,name`, [store.id])).rows;
  }

  @Post('categories')
  async createCategory(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    const parentId = body.parentId == null ? null : uuid(body.parentId, 'parentId');
    const { rows: [created] } = await pool.query(`
      INSERT INTO catalog.categories(store_id,parent_id,name,slug,description,position)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING *
    `, [store.id, parentId, text(body.name, 'name', 160), slug(body.slug), optionalText(body.description, 'description', 2000),
      body.position == null ? 0 : integer(body.position, 'position', 0, 100000)]);
    return created;
  }

  @Get('products')
  async products(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Query('status') status = '',
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment']);
    return (await pool.query(`
      SELECT p.id,p.name,p.slug,p.status,p.created_at AS "createdAt",p.updated_at AS "updatedAt",
        count(DISTINCT v.id)::integer AS "variantCount",COALESCE(sum(sl.available),0)::integer AS available
      FROM catalog.products p LEFT JOIN catalog.product_variants v ON v.product_id=p.id
      LEFT JOIN inventory.stock_levels sl ON sl.variant_id=v.id
      WHERE p.store_id=$1 AND ($2='' OR p.status=$2)
      GROUP BY p.id ORDER BY p.updated_at DESC
    `, [store.id, status])).rows;
  }

  @Post('products')
  async createProduct(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    const variants = array(body.variants, 'variants', 100).map((entry, index) => {
      const item = object(entry, `variants[${index}]`);
      return {
        sku: text(item.sku, `variants[${index}].sku`, 100),
        title: text(item.title, `variants[${index}].title`, 160),
        barcode: optionalText(item.barcode, `variants[${index}].barcode`, 100),
        priceMinor: integer(item.priceMinor, `variants[${index}].priceMinor`, 0, Number.MAX_SAFE_INTEGER),
        compareAtMinor: item.compareAtMinor == null ? null : integer(item.compareAtMinor, `variants[${index}].compareAtMinor`, 0, Number.MAX_SAFE_INTEGER),
        stock: item.stock == null ? 0 : integer(item.stock, `variants[${index}].stock`, 0, 100000000),
        isDefault: item.isDefault === true,
        metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : {},
      };
    });
    if (!variants.length) throw new ConflictException('At least one variant is required');
    if (!variants.some(v => v.isDefault)) variants[0].isDefault = true;
    if (variants.filter(v => v.isDefault).length !== 1) throw new ConflictException('Exactly one default variant is required');
    return transaction(async client => {
      const { rows: [product] } = await client.query(`
        INSERT INTO catalog.products(store_id,name,slug,short_description,description,status,seo_title,seo_description,published_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $6='active' THEN now() ELSE NULL END) RETURNING *
      `, [store.id, text(body.name, 'name', 200), slug(body.slug), optionalText(body.shortDescription, 'shortDescription', 500),
        optionalText(body.description, 'description', 20000), oneOf(body.status ?? 'draft', 'status', productStatuses),
        optionalText(body.seoTitle, 'seoTitle', 200), optionalText(body.seoDescription, 'seoDescription', 500)]);
      const categoryIds = array(body.categoryIds ?? [], 'categoryIds', 20).map(id => uuid(id, 'categoryId'));
      for (let index = 0; index < categoryIds.length; index++) {
        await client.query(`INSERT INTO catalog.product_categories(store_id,product_id,category_id,is_primary) VALUES($1,$2,$3,$4)`,
          [store.id, product.id, categoryIds[index], index === 0]);
      }
      const { rows: [priceList] } = await client.query(`SELECT id FROM pricing.price_lists WHERE store_id=$1 AND currency=$2 AND is_default`,
        [store.id, store.default_currency]);
      const locationId = body.locationId == null
        ? (await client.query(`SELECT id FROM inventory.locations WHERE store_id=$1 AND is_active ORDER BY code LIMIT 1`, [store.id])).rows[0]?.id
        : uuid(body.locationId, 'locationId');
      if (!priceList || !locationId) throw new ConflictException('Default price list or inventory location is missing');
      for (const variant of variants) {
        const { rows: [created] } = await client.query(`
          INSERT INTO catalog.product_variants(store_id,product_id,sku,barcode,title,is_default,metadata)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id
        `, [store.id, product.id, variant.sku, variant.barcode, variant.title, variant.isDefault, variant.metadata]);
        await client.query(`
          INSERT INTO pricing.variant_prices(store_id,price_list_id,variant_id,amount_minor,compare_at_minor)
          VALUES($1,$2,$3,$4,$5)
        `, [store.id, priceList.id, created.id, variant.priceMinor, variant.compareAtMinor]);
        await client.query(`
          INSERT INTO inventory.stock_levels(store_id,location_id,variant_id,on_hand,reorder_point)
          VALUES($1,$2,$3,$4,$5)
        `, [store.id, locationId, created.id, variant.stock,
          body.reorderPoint == null ? 0 : integer(body.reorderPoint, 'reorderPoint', 0, 100000000)]);
      }
      return product;
    });
  }

  @Patch('products/:id')
  async updateProduct(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    const status = body.status == null ? null : oneOf(body.status, 'status', productStatuses);
    const { rows: [updated] } = await pool.query(`
      UPDATE catalog.products SET
        name=COALESCE($3,name),short_description=COALESCE($4,short_description),description=COALESCE($5,description),
        status=COALESCE($6,status),published_at=CASE WHEN $6='active' AND published_at IS NULL THEN now() ELSE published_at END
      WHERE id=$1 AND store_id=$2 RETURNING *
    `, [uuid(id), store.id, body.name == null ? null : text(body.name, 'name', 200),
      body.shortDescription == null ? null : text(body.shortDescription, 'shortDescription', 500),
      body.description == null ? null : text(body.description, 'description', 20000), status]);
    if (!updated) throw new NotFoundException('Product not found');
    return updated;
  }

  @Get('inventory')
  async inventory(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment']);
    return (await pool.query(`
      SELECT sl.location_id AS "locationId",l.name AS location,sl.variant_id AS "variantId",v.sku,p.name AS product,
        v.title AS variant,sl.on_hand AS "onHand",sl.reserved,sl.available,sl.reorder_point AS "reorderPoint",sl.updated_at AS "updatedAt"
      FROM inventory.stock_levels sl JOIN inventory.locations l ON l.id=sl.location_id
      JOIN catalog.product_variants v ON v.id=sl.variant_id JOIN catalog.products p ON p.id=v.product_id
      WHERE sl.store_id=$1 ORDER BY p.name,v.title,l.name
    `, [store.id])).rows;
  }

  @Post('inventory/adjustments')
  async adjustInventory(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const { store, user } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment']);
    const locationId = uuid(body.locationId, 'locationId');
    const variantId = uuid(body.variantId, 'variantId');
    const delta = integer(body.delta, 'delta', -100000000, 100000000);
    if (!delta) throw new ConflictException('delta cannot be zero');
    return transaction(async client => {
      const { rows: [before] } = await client.query(`
        SELECT * FROM inventory.stock_levels WHERE store_id=$1 AND location_id=$2 AND variant_id=$3 FOR UPDATE
      `, [store.id, locationId, variantId]);
      if (!before || before.on_hand + delta < before.reserved) throw new ConflictException('Adjustment would make reserved stock unavailable');
      const after = before.on_hand + delta;
      await client.query(`UPDATE inventory.stock_levels SET on_hand=$4,updated_at=now() WHERE store_id=$1 AND location_id=$2 AND variant_id=$3`,
        [store.id, locationId, variantId, after]);
      const { rows: [movement] } = await client.query(`
        INSERT INTO inventory.stock_movements(store_id,location_id,variant_id,movement_type,quantity_delta,before_quantity,
          after_quantity,reason,reference_type,reference_id,actor_user_id)
        VALUES($1,$2,$3,'adjustment',$4,$5,$6,$7,'manual',$8,$9) RETURNING *
      `, [store.id, locationId, variantId, delta, before.on_hand, after, text(body.reason, 'reason', 500),
        optionalText(body.reference, 'reference', 160), user.id]);
      return movement;
    });
  }

  @Get('orders')
  async orders(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization);
    return (await pool.query(`
      SELECT id,order_number AS "orderNumber",customer_email AS "customerEmail",currency,total_minor AS "totalMinor",
        payment_status AS "paymentStatus",fulfillment_status AS "fulfillmentStatus",order_status AS "orderStatus",placed_at AS "placedAt"
      FROM sales.orders WHERE store_id=$1 ORDER BY placed_at DESC LIMIT 200
    `, [store.id])).rows;
  }

  @Get('orders/:id')
  async order(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization: string | undefined, @Param('id') id: string) {
    const { store } = await this.context(code, authorization);
    return loadOrder(store.id, uuid(id));
  }

  @Post('orders/:id/transitions')
  async transitionOrder(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const { store, user } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment']);
    const orderId = uuid(id);
    const next = oneOf(body.status, 'status', ['confirmed', 'packing', 'packed', 'shipped', 'delivered'] as const);
    const allowed: Record<string, string[]> = {
      unfulfilled: ['confirmed'], confirmed: ['packing', 'packed'], packing: ['packed'], packed: ['shipped'], shipped: ['delivered'],
    };
    return transaction(async client => {
      const { rows: [order] } = await client.query(`SELECT * FROM sales.orders WHERE id=$1 AND store_id=$2 FOR UPDATE`, [orderId, store.id]);
      if (!order) throw new NotFoundException('Order not found');
      if (!allowed[order.fulfillment_status]?.includes(next)) throw new ConflictException('Invalid fulfillment transition');
      await client.query(`UPDATE sales.orders SET fulfillment_status=$2,order_status=CASE WHEN $2='delivered' THEN 'completed' ELSE order_status END WHERE id=$1`,
        [orderId, next]);
      await client.query(`
        INSERT INTO sales.order_status_history(store_id,order_id,status_type,from_status,to_status,actor_type,actor_user_id)
        VALUES($1,$2,'fulfillment',$3,$4,'staff',$5)
      `, [store.id, orderId, order.fulfillment_status, next, user.id]);
      return loadOrder(store.id, orderId, client);
    });
  }

  @Post('orders/:id/shipments')
  async createShipment(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const { store, user } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment']);
    const orderId = uuid(id);
    return transaction(async client => {
      const { rows: [order] } = await client.query(`SELECT * FROM sales.orders WHERE id=$1 AND store_id=$2 FOR UPDATE`, [orderId, store.id]);
      if (!order) throw new NotFoundException('Order not found');
      if (order.fulfillment_status !== 'packed') throw new ConflictException('Order must be packed before shipment');
      const { rows: [location] } = await client.query(`
        SELECT location_id AS id FROM inventory.stock_movements
        WHERE store_id=$1 AND reference_type='order' AND reference_id=$2 ORDER BY id LIMIT 1
      `, [store.id, orderId]);
      const locationId = location?.id ?? (await client.query(
        `SELECT id FROM inventory.locations WHERE store_id=$1 AND is_active ORDER BY code LIMIT 1`, [store.id],
      )).rows[0]?.id;
      if (!locationId) throw new ConflictException('No fulfillment location is configured');
      const { rows: [fulfillment] } = await client.query(`
        INSERT INTO sales.fulfillments(store_id,order_id,location_id,status,assigned_to,packed_at,handed_over_at)
        VALUES($1,$2,$3,'handed_over',$4,now(),now()) RETURNING id
      `, [store.id, orderId, locationId, user.id]);
      await client.query(`
        INSERT INTO sales.fulfillment_items(store_id,fulfillment_id,order_item_id,quantity)
        SELECT $1,$2,id,quantity FROM sales.order_items WHERE order_id=$3
      `, [store.id, fulfillment.id, orderId]);
      const carrier = text(body.carrier, 'carrier', 120);
      const trackingNumber = optionalText(body.trackingNumber, 'trackingNumber', 200);
      const { rows: [shipment] } = await client.query(`
        INSERT INTO sales.shipments(store_id,fulfillment_id,carrier,tracking_number,tracking_url,status,estimated_delivery_at,shipped_at)
        VALUES($1,$2,$3,$4,$5,'in_transit',$6,now()) RETURNING *
      `, [store.id, fulfillment.id, carrier, trackingNumber, optionalText(body.trackingUrl, 'trackingUrl', 1000),
        body.estimatedDeliveryAt == null ? null : text(body.estimatedDeliveryAt, 'estimatedDeliveryAt', 50)]);
      await client.query(`
        INSERT INTO sales.tracking_events(store_id,shipment_id,status,description,occurred_at)
        VALUES($1,$2,'in_transit','Shipment handed to carrier',now())
      `, [store.id, shipment.id]);
      await client.query(`UPDATE sales.orders SET fulfillment_status='shipped' WHERE id=$1`, [orderId]);
      await client.query(`
        INSERT INTO sales.order_status_history(store_id,order_id,status_type,from_status,to_status,actor_type,actor_user_id)
        VALUES($1,$2,'fulfillment','packed','shipped','staff',$3)
      `, [store.id, orderId, user.id]);
      await enqueueOrderEvent(client, store.id, orderId, 'order.shipped');
      return shipment;
    });
  }

  @Get('returns')
  async returns(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment', 'support']);
    return (await pool.query(`
      SELECT r.id,r.return_number AS "returnNumber",r.order_id AS "orderId",o.order_number AS "orderNumber",
        r.reason,r.status,r.requested_at AS "requestedAt",r.resolved_at AS "resolvedAt",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('orderItemId',ri.order_item_id,'quantity',ri.quantity,'resolution',ri.resolution))
          FROM sales.return_items ri WHERE ri.return_id=r.id),'[]'::jsonb) AS items
      FROM sales.returns r JOIN sales.orders o ON o.id=r.order_id
      WHERE r.store_id=$1 ORDER BY r.requested_at DESC LIMIT 200
    `, [store.id])).rows;
  }

  @Post('returns/:id/transitions')
  async transitionReturn(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager', 'fulfillment', 'support']);
    const next = oneOf(body.status, 'status', ['approved', 'received', 'rejected', 'cancelled'] as const);
    const allowed: Record<string, string[]> = { requested: ['approved', 'rejected', 'cancelled'], approved: ['received', 'cancelled'] };
    return transaction(async client => {
      const { rows: [current] } = await client.query(`SELECT * FROM sales.returns WHERE id=$1 AND store_id=$2 FOR UPDATE`, [uuid(id), store.id]);
      if (!current) throw new NotFoundException('Return not found');
      if (!allowed[current.status]?.includes(next)) throw new ConflictException('Invalid return transition');
      const { rows: [updated] } = await client.query(`
        UPDATE sales.returns SET status=$3,resolved_at=CASE WHEN $3 IN ('rejected','cancelled') THEN now() ELSE resolved_at END
        WHERE id=$1 AND store_id=$2 RETURNING *
      `, [current.id, store.id, next]);
      return updated;
    });
  }

  @Post('payments/:id/refunds')
  async refund(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const { store, user } = await this.context(code, authorization, ['owner', 'store_manager']);
    const paymentId = uuid(id);
    const amount = integer(body.amountMinor, 'amountMinor', 1, Number.MAX_SAFE_INTEGER);
    const reason = text(body.reason, 'reason', 1000);
    const prepared = await transaction(async client => {
      const { rows: [payment] } = await client.query(`
        SELECT p.*,si.provider_code,si.config,si.secret_reference,o.order_number
        FROM sales.payments p JOIN sales.orders o ON o.id=p.order_id
        LEFT JOIN integration.store_integrations si ON si.id=p.integration_id
        WHERE p.id=$1 AND p.store_id=$2 FOR UPDATE OF p
      `, [paymentId, store.id]);
      if (!payment || payment.status !== 'captured') throw new ConflictException('Only captured payments can be refunded');
      const { rows: [totals] } = await client.query(`
        SELECT COALESCE(sum(amount_minor) FILTER (WHERE status IN ('pending','succeeded')),0)::bigint AS refunded
        FROM sales.refunds WHERE payment_id=$1
      `, [paymentId]);
      if (Number(totals.refunded) + amount > Number(payment.amount_minor)) throw new ConflictException('Refund exceeds the captured amount');
      const { rows: [refund] } = await client.query(`
        INSERT INTO sales.refunds(store_id,payment_id,amount_minor,reason,status,requested_by)
        VALUES($1,$2,$3,$4,'pending',$5) RETURNING *
      `, [store.id, paymentId, amount, reason, user.id]);
      return { payment, refund };
    });
    try {
      const result = await refundPayment({
        id: prepared.refund.id,
        providerPaymentId: prepared.payment.provider_payment_id,
        amountMinor: amount,
        currency: prepared.payment.currency,
        reason,
      }, {
        providerCode: prepared.payment.provider_code ?? prepared.payment.provider,
        config: prepared.payment.config ?? {},
        secretReference: prepared.payment.secret_reference,
      });
      return transaction(async client => {
        const { rows: [updated] } = await client.query(`
          UPDATE sales.refunds SET provider_refund_id=$2,status='succeeded',completed_at=now() WHERE id=$1 RETURNING *
        `, [prepared.refund.id, result.reference]);
        const { rows: [remaining] } = await client.query(`
          SELECT p.amount_minor-COALESCE(sum(r.amount_minor) FILTER (WHERE r.status='succeeded'),0) AS balance
          FROM sales.payments p LEFT JOIN sales.refunds r ON r.payment_id=p.id WHERE p.id=$1 GROUP BY p.id
        `, [paymentId]);
        if (Number(remaining.balance) === 0) {
          await client.query(`UPDATE sales.payments SET status='refunded',updated_at=now() WHERE id=$1`, [paymentId]);
          await client.query(`UPDATE sales.orders SET payment_status='refunded' WHERE id=$1`, [prepared.payment.order_id]);
        }
        await enqueueOrderEvent(client, store.id, prepared.payment.order_id, 'order.refunded');
        return updated;
      });
    } catch (error) {
      await pool.query(`UPDATE sales.refunds SET status='failed',completed_at=now() WHERE id=$1`, [prepared.refund.id]);
      throw error;
    }
  }

  @Get('customers')
  async customers(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager', 'support']);
    return (await pool.query(`
      SELECT u.id,u.full_name AS "fullName",u.email,u.phone,count(o.id)::integer AS orders,
        COALESCE(sum(o.total_minor) FILTER (WHERE o.order_status<>'cancelled'),0)::bigint AS "lifetimeValueMinor",
        max(o.placed_at) AS "lastOrderAt"
      FROM iam.customer_profiles cp JOIN iam.users u ON u.id=cp.user_id
      LEFT JOIN sales.orders o ON o.store_id=cp.store_id AND o.user_id=u.id
      WHERE cp.store_id=$1 GROUP BY u.id ORDER BY max(o.placed_at) DESC NULLS LAST
    `, [store.id])).rows;
  }

  @Get('payments')
  async payments(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    return (await pool.query(`
      SELECT p.id,o.order_number AS "orderNumber",p.provider,p.method,p.amount_minor AS "amountMinor",p.currency,p.status,
        p.provider_payment_id AS "providerPaymentId",p.created_at AS "createdAt"
      FROM sales.payments p JOIN sales.orders o ON o.id=p.order_id WHERE p.store_id=$1 ORDER BY p.created_at DESC LIMIT 200
    `, [store.id])).rows;
  }

  @Get('integrations')
  async integrations(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner']);
    return (await pool.query(`
      SELECT si.id,pc.integration_type AS type,si.provider_code AS provider,si.name,si.status,si.priority,
        si.is_default AS "isDefault",si.config,si.secret_reference IS NOT NULL AS "hasSecret",si.health_status AS "healthStatus"
      FROM integration.store_integrations si JOIN integration.provider_catalog pc ON pc.code=si.provider_code
      WHERE si.store_id=$1 ORDER BY pc.integration_type,si.priority
    `, [store.id])).rows;
  }

  @Patch('integrations/:id')
  async updateIntegration(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner']);
    const status = body.status == null ? null : oneOf(body.status, 'status', ['disabled', 'test', 'active', 'error'] as const);
    const config = body.config == null ? null : object(body.config, 'config');
    const { rows: [updated] } = await pool.query(`
      UPDATE integration.store_integrations SET status=COALESCE($3,status),config=COALESCE($4,config),
        secret_reference=COALESCE($5,secret_reference),updated_at=now()
      WHERE id=$1 AND store_id=$2 RETURNING id,provider_code AS provider,name,status,config,secret_reference IS NOT NULL AS "hasSecret"
    `, [uuid(id), store.id, status, config, body.secretReference == null ? null : text(body.secretReference, 'secretReference', 500)]);
    if (!updated) throw new NotFoundException('Integration not found');
    return updated;
  }

  @Get('themes')
  async themes(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    return (await pool.query(`
      SELECT t.id,t.code,t.name,t.version,t.is_active AS "isActive",t.status,
        COALESCE((SELECT jsonb_object_agg(tt.token_key,tt.value) FROM core.theme_tokens tt WHERE tt.theme_id=t.id),'{}') AS tokens
      FROM core.themes t WHERE t.store_id=$1 ORDER BY t.name,t.version DESC
    `, [store.id])).rows;
  }

  @Post('themes/:id/activation')
  async activateTheme(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    return transaction(async client => {
      await client.query(`UPDATE core.themes SET is_active=false WHERE store_id=$1 AND is_active`, [store.id]);
      const { rows: [theme] } = await client.query(`
        UPDATE core.themes SET is_active=true,status='published',published_at=COALESCE(published_at,now())
        WHERE id=$1 AND store_id=$2 RETURNING *
      `, [uuid(id), store.id]);
      if (!theme) throw new NotFoundException('Theme not found');
      return theme;
    });
  }

  @Put('themes/:id/tokens/:key')
  async updateThemeToken(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Param('key') key: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    const { rows: [token] } = await pool.query(`
      INSERT INTO core.theme_tokens(theme_id,token_key,token_type,value)
      SELECT t.id,$3,$4,$5 FROM core.themes t WHERE t.id=$1 AND t.store_id=$2
      ON CONFLICT(theme_id,token_key) DO UPDATE SET token_type=EXCLUDED.token_type,value=EXCLUDED.value
      RETURNING *
    `, [uuid(id), store.id, text(key, 'key', 160),
      oneOf(body.type, 'type', ['color', 'font_family', 'font_size', 'font_weight', 'line_height', 'letter_spacing', 'spacing', 'radius', 'shadow', 'dimension', 'number', 'string'] as const),
      body.value]);
    if (!token) throw new NotFoundException('Theme not found');
    return token;
  }

  @Put('content/:key')
  async upsertContent(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('key') key: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    const channel = oneOf(body.channel ?? 'all', 'channel', ['all', 'web', 'mobile', 'admin', 'email', 'sms', 'push', 'whatsapp'] as const);
    const type = oneOf(body.type, 'type', ['text', 'rich_text', 'image', 'link', 'json'] as const);
    const { rows: [entry] } = await pool.query(`
      INSERT INTO core.content_entries(store_id,content_key,locale,channel,content_type,value,status,published_at)
      VALUES($1,$2,$3,$4,$5,$6,'published',now())
      ON CONFLICT(store_id,content_key,locale,channel) DO UPDATE
        SET content_type=EXCLUDED.content_type,value=EXCLUDED.value,status='published',published_at=now(),updated_at=now()
      RETURNING *
    `, [store.id, text(key, 'key', 200), body.locale == null ? store.default_locale : text(body.locale, 'locale', 20), channel, type, body.value]);
    return entry;
  }

  @Get('notification-templates')
  async templates(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    return (await pool.query(`SELECT * FROM notification.templates WHERE store_id=$1 ORDER BY event_key,channel,version DESC`, [store.id])).rows;
  }

  @Put('notification-templates/:event/:channel')
  async upsertTemplate(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('event') event: string,
    @Param('channel') channelInput: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager']);
    const channel = oneOf(channelInput, 'channel', ['email', 'sms', 'push', 'whatsapp', 'in_app'] as const);
    const locale = body.locale == null ? store.default_locale : text(body.locale, 'locale', 20);
    return transaction(async client => {
      await client.query(`
        UPDATE notification.templates SET status='archived'
        WHERE store_id=$1 AND event_key=$2 AND channel=$3 AND locale=$4 AND status='published'
      `, [store.id, event, channel, locale]);
      const { rows: [created] } = await client.query(`
        INSERT INTO notification.templates(store_id,event_key,channel,locale,version,status,subject_template,body_template,data_contract,published_at)
        VALUES($1,$2,$3,$4,COALESCE((SELECT max(version)+1 FROM notification.templates WHERE store_id=$1 AND event_key=$2 AND channel=$3 AND locale=$4),1),
          'published',$5,$6,$7,now()) RETURNING *
      `, [store.id, text(event, 'event', 120), channel, locale, optionalText(body.subject, 'subject', 500),
        text(body.body, 'body', 20000), body.dataContract && typeof body.dataContract === 'object' ? body.dataContract : {}]);
      return created;
    });
  }

  @Get('notification-deliveries')
  async notificationDeliveries(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner', 'store_manager', 'support']);
    return (await pool.query(`
      SELECT id,event_key AS "event",channel,destination,status,attempts,provider_message_id AS "providerMessageId",
        sent_at AS "sentAt",delivered_at AS "deliveredAt",opened_at AS "openedAt",created_at AS "createdAt"
      FROM notification.messages WHERE store_id=$1 ORDER BY created_at DESC LIMIT 200
    `, [store.id])).rows;
  }

  @Get('settings')
  async settings(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const { store } = await this.context(code, authorization, ['owner']);
    const values = (await pool.query(`SELECT namespace,key,value,is_public AS "isPublic" FROM core.store_settings WHERE store_id=$1 ORDER BY namespace,key`, [store.id])).rows;
    return { store, values };
  }

  @Put('settings/:namespace/:key')
  async updateSetting(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('namespace') namespace: string,
    @Param('key') key: string,
    @Body() body: Input,
  ) {
    const { store } = await this.context(code, authorization, ['owner']);
    const isPublic = body.isPublic == null ? false : boolean(body.isPublic, 'isPublic');
    const { rows: [setting] } = await pool.query(`
      INSERT INTO core.store_settings(store_id,namespace,key,value,is_public) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(store_id,namespace,key) DO UPDATE SET value=EXCLUDED.value,is_public=EXCLUDED.is_public,updated_at=now()
      RETURNING *
    `, [store.id, text(namespace, 'namespace', 80), text(key, 'key', 120), body.value, isPublic]);
    return setting;
  }
}
