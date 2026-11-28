import {
  BadRequestException, Body, ConflictException, Controller, Delete, Get, Headers,
  NotFoundException, Param, Patch, Post, Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { randomBytes } from 'node:crypto';
import { loadCart, loadOrder, assertOrderAccess, paymentAdapter } from './commerce';
import { pool, transaction } from './db';
import { enqueueOrderEvent } from './notifications';
import { capturePayment } from './payments';
import { actor, opaqueHash, optionalActor, resolveStore } from './security';
import { array, email, Input, integer, object, oneOf, optionalText, phone, text, uuid } from './validation';

async function assertCartAccess(cart: Record<string, unknown>, userId?: string) {
  if (cart.user_id && cart.user_id !== userId) throw new NotFoundException('Cart not found');
}

@Controller('api/v1/carts')
@ApiTags('Cart')
export class CartController {
  @Post()
  async create(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const anonymousId = user ? null : text(body.anonymousId, 'anonymousId', 128);
    const { rows: [cart] } = await pool.query(`
      INSERT INTO sales.carts(store_id,user_id,anonymous_id,currency,expires_at)
      VALUES($1,$2,$3,$4,now()+interval '30 days') RETURNING id
    `, [store.id, user?.id ?? null, anonymousId, store.default_currency]);
    return loadCart(store.id, cart.id);
  }

  @Get(':id')
  async get(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const cart = await loadCart(store.id, uuid(id));
    await assertCartAccess(cart, user?.id);
    return cart;
  }

  @Post(':id/items')
  async addItem(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const cartId = uuid(id);
    const cart = await loadCart(store.id, cartId);
    await assertCartAccess(cart, user?.id);
    if (cart.status !== 'active') throw new ConflictException('Cart is not active');
    const variantId = uuid(body.variantId, 'variantId');
    const quantity = integer(body.quantity, 'quantity', 1, 1000);
    await transaction(async client => {
      const { rows: [variant] } = await client.query(`
        SELECT v.id,v.status,vp.amount_minor,
          COALESCE((SELECT sum(sl.available) FROM inventory.stock_levels sl WHERE sl.variant_id=v.id),0)::integer AS available
        FROM catalog.product_variants v
        JOIN catalog.products p ON p.id=v.product_id AND p.status='active'
        JOIN pricing.price_lists pl ON pl.store_id=v.store_id AND pl.is_default AND pl.currency=$3
        JOIN pricing.variant_prices vp ON vp.price_list_id=pl.id AND vp.variant_id=v.id
        WHERE v.id=$1 AND v.store_id=$2 AND v.status='active'
      `, [variantId, store.id, store.default_currency]);
      if (!variant) throw new NotFoundException('Variant not found');
      const { rows: [current] } = await client.query(`
        SELECT quantity FROM sales.cart_items WHERE cart_id=$1 AND variant_id=$2 FOR UPDATE
      `, [cartId, variantId]);
      const requestedTotal = Number(current?.quantity ?? 0) + quantity;
      if (Number(variant.available) < requestedTotal) throw new ConflictException('Requested quantity is unavailable');
      await client.query(`
        INSERT INTO sales.cart_items(store_id,cart_id,variant_id,quantity,unit_price_minor)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(cart_id,variant_id) DO UPDATE SET quantity=sales.cart_items.quantity+EXCLUDED.quantity,
          unit_price_minor=EXCLUDED.unit_price_minor
      `, [store.id, cartId, variantId, quantity, variant.amount_minor]);
    });
    return loadCart(store.id, cartId);
  }

  @Patch(':id/items/:itemId')
  async updateItem(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const cartId = uuid(id);
    const cart = await loadCart(store.id, cartId);
    await assertCartAccess(cart, user?.id);
    const quantity = integer(body.quantity, 'quantity', 1, 1000);
    const result = await pool.query(`
      UPDATE sales.cart_items ci SET quantity=$4
      FROM catalog.product_variants v
      WHERE ci.id=$1 AND ci.cart_id=$2 AND ci.store_id=$3 AND v.id=ci.variant_id
        AND $4 <= (SELECT COALESCE(sum(sl.available),0) FROM inventory.stock_levels sl WHERE sl.variant_id=v.id)
    `, [uuid(itemId), cartId, store.id, quantity]);
    if (!result.rowCount) throw new ConflictException('Cart item was not found or quantity is unavailable');
    return loadCart(store.id, cartId);
  }

  @Delete(':id/items/:itemId')
  async removeItem(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Param('id') id: string,
    @Param('itemId') itemId: string,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const cartId = uuid(id);
    const cart = await loadCart(store.id, cartId);
    await assertCartAccess(cart, user?.id);
    await pool.query(`DELETE FROM sales.cart_items WHERE id=$1 AND cart_id=$2 AND store_id=$3`, [uuid(itemId), cartId, store.id]);
    return loadCart(store.id, cartId);
  }

  @Get(':id/shipping-options')
  async shippingOptions(@Headers('x-store-code') code: string | undefined, @Param('id') id: string) {
    const store = await resolveStore(code);
    const cart = await loadCart(store.id, uuid(id));
    return (await pool.query(`
      SELECT id,code,name,service_level AS "serviceLevel",
        CASE WHEN free_over_minor IS NOT NULL AND $2>=free_over_minor THEN 0 ELSE price_minor END AS "priceMinor",
        min_delivery_days AS "minDeliveryDays",max_delivery_days AS "maxDeliveryDays"
      FROM sales.shipping_methods WHERE store_id=$1 AND is_active ORDER BY price_minor,name
    `, [store.id, cart.subtotal_minor])).rows;
  }
}

@Controller('api/v1/orders')
@ApiTags('Orders')
export class OrderController {
  @Post()
  async create(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const key = text(idempotencyKey, 'Idempotency-Key', 128);
    const cartId = uuid(body.cartId, 'cartId');
    const cart = await loadCart(store.id, cartId);
    await assertCartAccess(cart, user?.id);
    const customer = object(body.customer, 'customer');
    const customerEmail = user?.email ?? email(customer.email);
    const customerPhone = user?.phone ?? phone(customer.phone);
    const address = object(body.shippingAddress, 'shippingAddress');
    const shippingMethodId = uuid(body.shippingMethodId, 'shippingMethodId');
    const accessToken = randomBytes(32).toString('hex');
    const result = await transaction(async client => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [`${store.id}:${key}`]);
      const { rows: [existing] } = await client.query(`SELECT id FROM sales.orders WHERE store_id=$1 AND idempotency_key=$2`, [store.id, key]);
      if (existing) return { order: await loadOrder(store.id, existing.id, client), created: false };
      const { rows: [lockedCart] } = await client.query(`SELECT status FROM sales.carts WHERE id=$1 AND store_id=$2 FOR UPDATE`, [cartId, store.id]);
      const { rows: [contents] } = await client.query(`SELECT EXISTS(SELECT 1 FROM sales.cart_items WHERE cart_id=$1) AS has_items`, [cartId]);
      if (lockedCart?.status !== 'active' || !contents.has_items) throw new ConflictException('Cart is empty or inactive');
      const { rows: [shipping] } = await client.query(`
        SELECT *,CASE WHEN free_over_minor IS NOT NULL AND $3>=free_over_minor THEN 0 ELSE price_minor END AS charged_minor
        FROM sales.shipping_methods WHERE id=$1 AND store_id=$2 AND is_active FOR SHARE
      `, [shippingMethodId, store.id, cart.subtotal_minor]);
      if (!shipping) throw new BadRequestException('Invalid shipping method');
      const orderNumber = `${store.code.toUpperCase()}-${Date.now().toString(36).toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;
      const total = Number(cart.subtotal_minor) + Number(shipping.charged_minor);
      const { rows: [created] } = await client.query(`
        INSERT INTO sales.orders(store_id,order_number,user_id,cart_id,idempotency_key,currency,item_subtotal_minor,
          shipping_minor,total_minor,customer_email,customer_phone,metadata)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
      `, [store.id, orderNumber, user?.id ?? null, cartId, key, store.default_currency, cart.subtotal_minor,
        shipping.charged_minor, total, customerEmail, customerPhone,
        { accessTokenHash: opaqueHash(accessToken), shippingMethodId, shippingMethodCode: shipping.code }]);
      await client.query(`
        INSERT INTO sales.order_items(store_id,order_id,product_id,variant_id,sku,product_name,variant_name,quantity,
          unit_price_minor,line_total_minor,attributes_snapshot)
        SELECT $1,$2,p.id,v.id,v.sku,p.name,v.title,ci.quantity,ci.unit_price_minor,ci.quantity*ci.unit_price_minor,
          jsonb_build_object('variantMetadata',v.metadata)
        FROM sales.cart_items ci JOIN catalog.product_variants v ON v.id=ci.variant_id
        JOIN catalog.products p ON p.id=v.product_id WHERE ci.cart_id=$3
      `, [store.id, created.id, cartId]);
      await client.query(`
        INSERT INTO sales.order_addresses(order_id,store_id,address_type,recipient_name,phone,line1,line2,city,state,postal_code,country_code)
        VALUES($1,$2,'shipping',$3,$4,$5,$6,$7,$8,$9,$10)
      `, [created.id, store.id, text(address.recipientName, 'recipientName', 160), phone(address.phone),
        text(address.line1, 'line1', 240), optionalText(address.line2, 'line2', 240), text(address.city, 'city', 120),
        optionalText(address.state, 'state', 120), text(address.postalCode, 'postalCode', 20), String(address.countryCode ?? 'IN').toUpperCase()]);
      await client.query(`UPDATE sales.carts SET status='converted' WHERE id=$1`, [cartId]);
      await client.query(`
        INSERT INTO sales.order_status_history(store_id,order_id,status_type,to_status,actor_type,actor_user_id)
        VALUES($1,$2,'order','open',$3,$4)
      `, [store.id, created.id, user ? 'customer' : 'system', user?.id ?? null]);
      await client.query(`
        INSERT INTO ops.outbox_events(store_id,aggregate_type,aggregate_id,event_type,payload)
        VALUES($1,'order',$2::uuid,'order.placed',jsonb_build_object('orderId',$2::uuid))
      `, [store.id, created.id]);
      await enqueueOrderEvent(client, store.id, created.id, 'order.placed');
      return { order: await loadOrder(store.id, created.id, client), created: true };
    });
    return { ...result.order, orderAccessToken: !user && result.created ? accessToken : undefined };
  }

  @Get()
  async list(@Headers('x-store-code') code: string | undefined, @Headers('authorization') authorization?: string) {
    const store = await resolveStore(code);
    const user = await actor(authorization, store);
    const result = await pool.query(`
      SELECT id,order_number AS "orderNumber",currency,total_minor AS "totalMinor",payment_status AS "paymentStatus",
        fulfillment_status AS "fulfillmentStatus",order_status AS "orderStatus",placed_at AS "placedAt"
      FROM sales.orders WHERE store_id=$1 AND user_id=$2 ORDER BY placed_at DESC
    `, [store.id, user.id]);
    return result.rows;
  }

  @Get(':id')
  async get(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-order-token') orderToken: string | undefined,
    @Param('id') id: string,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const order = await loadOrder(store.id, uuid(id));
    assertOrderAccess(order, user, orderToken);
    return order;
  }

  @Post(':id/payments')
  async pay(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-order-token') orderToken: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const orderId = uuid(id);
    let order = await loadOrder(store.id, orderId);
    assertOrderAccess(order, user, orderToken);
    if (order.payment_status === 'paid') return order;
    if (order.order_status !== 'open' || order.payment_status !== 'pending') throw new ConflictException('Order cannot be paid');
    const method = oneOf(body.method, 'method', ['upi', 'card', 'wallet', 'net_banking', 'cod'] as const);
    const adapter = await paymentAdapter(store);
    const claim = await transaction(async client => {
      const { rows: [lockedOrder] } = await client.query(`SELECT * FROM sales.orders WHERE id=$1 AND store_id=$2 FOR UPDATE`, [orderId, store.id]);
      if (lockedOrder.payment_status === 'paid') return { alreadyPaid: true, paymentId: null, reservations: [] };
      if (lockedOrder.order_status !== 'open' || lockedOrder.payment_status !== 'pending') throw new ConflictException('Order cannot be paid');
      const captureKey = `capture:${orderId}`;
      const { rows: [existingPayment] } = await client.query(`
        SELECT * FROM sales.payments WHERE store_id=$1 AND idempotency_key=$2 FOR UPDATE
      `, [store.id, captureKey]);
      let paymentId: string;
      if (existingPayment) {
        if (existingPayment.status === 'created' || existingPayment.status === 'authorized') {
          throw new ConflictException('Payment is already in progress');
        }
        if (!['failed', 'cancelled'].includes(existingPayment.status)) return { alreadyPaid: true, paymentId: existingPayment.id, reservations: [] };
        paymentId = existingPayment.id;
        await client.query(`
          UPDATE sales.payments SET integration_id=$2,provider=$3,provider_payment_id=NULL,method=$4,status='created',
            failure_code=NULL,failure_message=NULL,updated_at=now() WHERE id=$1
        `, [paymentId, adapter.id, adapter.provider_code, method]);
      } else {
        const { rows: [createdPayment] } = await client.query(`
          INSERT INTO sales.payments(store_id,order_id,integration_id,provider,method,amount_minor,currency,status,idempotency_key)
          VALUES($1,$2,$3,$4,$5,$6,$7,'created',$8) RETURNING id
        `, [store.id, orderId, adapter.id, adapter.provider_code, method, order.total_minor, order.currency, captureKey]);
        paymentId = createdPayment.id;
      }
      const rows: { id: string; location_id: string; variant_id: string; quantity: number }[] = [];
      const { rows: items } = await client.query(`SELECT variant_id,quantity FROM sales.order_items WHERE order_id=$1 ORDER BY variant_id`, [orderId]);
      for (const item of items) {
        const { rows: [stock] } = await client.query(`
          SELECT location_id,variant_id FROM inventory.stock_levels
          WHERE store_id=$1 AND variant_id=$2 AND available >= $3
          ORDER BY available DESC FOR UPDATE SKIP LOCKED LIMIT 1
        `, [store.id, item.variant_id, item.quantity]);
        if (!stock) throw new ConflictException('One or more items are no longer available');
        await client.query(`UPDATE inventory.stock_levels SET reserved=reserved+$3 WHERE location_id=$1 AND variant_id=$2`,
          [stock.location_id, stock.variant_id, item.quantity]);
        const { rows: [reservation] } = await client.query(`
          INSERT INTO inventory.reservations(store_id,location_id,variant_id,order_id,quantity,expires_at)
          VALUES($1,$2,$3,$4,$5,now()+interval '2 minutes') RETURNING id,location_id,variant_id,quantity
        `, [store.id, stock.location_id, stock.variant_id, orderId, item.quantity]);
        rows.push(reservation);
      }
      return { alreadyPaid: false, paymentId, reservations: rows };
    });
    if (claim.alreadyPaid) return loadOrder(store.id, orderId);
    const reservations = claim.reservations;
    let capture;
    try {
      capture = method === 'cod'
        ? { reference: `cod_${orderId}`, providerStatus: 'cod_pending', response: { method: 'cod' } }
        : await capturePayment({ id: orderId, orderNumber: order.order_number, totalMinor: Number(order.total_minor), currency: order.currency },
          { providerCode: adapter.provider_code, config: adapter.config, secretReference: adapter.secret_reference });
    } catch (error) {
      await transaction(async client => {
        for (const reservation of reservations) {
          await client.query(`UPDATE inventory.stock_levels SET reserved=reserved-$3 WHERE location_id=$1 AND variant_id=$2`,
            [reservation.location_id, reservation.variant_id, reservation.quantity]);
        }
        await client.query(`UPDATE inventory.reservations SET status='released' WHERE order_id=$1 AND status='active'`, [orderId]);
        await client.query(`
          UPDATE sales.payments SET status='failed',failure_code='provider_error',failure_message='Capture failed',updated_at=now()
          WHERE id=$1 AND status='created'
        `, [claim.paymentId]);
      });
      throw error;
    }
    order = await transaction(async client => {
      const { rows: [locked] } = await client.query(`SELECT * FROM sales.orders WHERE id=$1 AND store_id=$2 FOR UPDATE`, [orderId, store.id]);
      if (locked.payment_status === 'paid') return loadOrder(store.id, orderId, client);
      for (const reservation of reservations) {
        const { rows: [before] } = await client.query(`
          SELECT on_hand,reserved FROM inventory.stock_levels WHERE location_id=$1 AND variant_id=$2 FOR UPDATE
        `, [reservation.location_id, reservation.variant_id]);
        await client.query(`
          UPDATE inventory.stock_levels SET on_hand=on_hand-$3,reserved=reserved-$3,updated_at=now()
          WHERE location_id=$1 AND variant_id=$2
        `, [reservation.location_id, reservation.variant_id, reservation.quantity]);
        await client.query(`
          INSERT INTO inventory.stock_movements(store_id,location_id,variant_id,movement_type,quantity_delta,
            before_quantity,after_quantity,reason,reference_type,reference_id,actor_user_id)
          VALUES($1,$2,$3,'sale',$4,$5,$6,'Order payment','order',$7,$8)
        `, [store.id, reservation.location_id, reservation.variant_id, -reservation.quantity,
          before.on_hand, before.on_hand - reservation.quantity, orderId, user?.id ?? null]);
      }
      await client.query(`UPDATE inventory.reservations SET status='committed' WHERE order_id=$1 AND status='active'`, [orderId]);
      const paymentStatus = method === 'cod' ? 'cod_pending' : 'paid';
      await client.query(`
        UPDATE sales.payments SET provider_payment_id=$2,status=$3,captured_at=CASE WHEN $3='captured' THEN now() ELSE NULL END,
          updated_at=now() WHERE id=$1
      `, [claim.paymentId, capture.reference, method === 'cod' ? 'created' : 'captured']);
      await client.query(`
        INSERT INTO sales.payment_attempts(store_id,payment_id,attempt_number,request_reference,provider_status,response_payload,completed_at)
        VALUES($1,$2,COALESCE((SELECT max(attempt_number)+1 FROM sales.payment_attempts WHERE payment_id=$2),1),$3,$4,$5,now())
      `, [store.id, claim.paymentId, capture.reference, capture.providerStatus, capture.response]);
      await client.query(`UPDATE sales.orders SET payment_status=$2,fulfillment_status='confirmed' WHERE id=$1`, [orderId, paymentStatus]);
      await client.query(`
        INSERT INTO sales.invoices(store_id,order_id,invoice_number,snapshot)
        SELECT store_id,id,order_number,jsonb_build_object('orderNumber',order_number,'currency',currency,'totalMinor',total_minor)
        FROM sales.orders WHERE id=$1 ON CONFLICT(order_id) DO NOTHING
      `, [orderId]);
      await client.query(`
        INSERT INTO sales.order_status_history(store_id,order_id,status_type,from_status,to_status,actor_type,actor_user_id)
        VALUES($1,$2,'payment','pending',$3,$4,$5)
      `, [store.id, orderId, paymentStatus, user ? 'customer' : 'system', user?.id ?? null]);
      await enqueueOrderEvent(client, store.id, orderId, method === 'cod' ? 'order.cod_confirmed' : 'order.paid');
      return loadOrder(store.id, orderId, client);
    });
    return order;
  }

  @Post(':id/cancellation')
  async cancel(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-order-token') orderToken: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const orderId = uuid(id);
    const order = await loadOrder(store.id, orderId);
    assertOrderAccess(order, user, orderToken);
    if (order.payment_status !== 'pending') throw new ConflictException('Paid orders require the refund workflow');
    return transaction(async client => {
      await client.query(`
        UPDATE sales.orders SET order_status='cancelled',fulfillment_status='cancelled',cancelled_at=now(),cancellation_reason=$2
        WHERE id=$1
      `, [orderId, text(body.reason, 'reason', 500)]);
      await enqueueOrderEvent(client, store.id, orderId, 'order.cancelled');
      return loadOrder(store.id, orderId, client);
    });
  }

  @Get(':id/invoice')
  async invoice(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-order-token') orderToken: string | undefined,
    @Param('id') id: string,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const order = await loadOrder(store.id, uuid(id));
    assertOrderAccess(order, user, orderToken);
    const { rows: [invoice] } = await pool.query(`SELECT * FROM sales.invoices WHERE order_id=$1 AND store_id=$2`, [order.id, store.id]);
    if (!invoice) throw new NotFoundException('Invoice is not available');
    return invoice;
  }

  @Post(':id/returns')
  async requestReturn(
    @Headers('x-store-code') code: string | undefined,
    @Headers('authorization') authorization: string | undefined,
    @Headers('x-order-token') orderToken: string | undefined,
    @Param('id') id: string,
    @Body() body: Input,
  ) {
    const store = await resolveStore(code);
    const user = await optionalActor(authorization, store);
    const orderId = uuid(id);
    const order = await loadOrder(store.id, orderId);
    assertOrderAccess(order, user, orderToken);
    if (order.fulfillment_status !== 'delivered') throw new ConflictException('Only delivered orders can be returned');
    const items = array(body.items, 'items', 100).map((entry, index) => {
      const item = object(entry, `items[${index}]`);
      return {
        orderItemId: uuid(item.orderItemId, `items[${index}].orderItemId`),
        quantity: integer(item.quantity, `items[${index}].quantity`, 1, 1000),
        resolution: oneOf(item.resolution ?? 'refund', `items[${index}].resolution`, ['refund', 'replacement', 'store_credit'] as const),
      };
    });
    if (!items.length) throw new BadRequestException('At least one return item is required');
    if (new Set(items.map(item => item.orderItemId)).size !== items.length) throw new BadRequestException('Duplicate return items are not allowed');
    return transaction(async client => {
      for (const item of items) {
        const { rows: [eligible] } = await client.query(`
          SELECT oi.quantity-COALESCE((SELECT sum(ri.quantity) FROM sales.return_items ri
            JOIN sales.returns r ON r.id=ri.return_id
            WHERE ri.order_item_id=oi.id AND r.status NOT IN ('rejected','cancelled')),0) AS remaining
          FROM sales.order_items oi WHERE oi.id=$1 AND oi.order_id=$2 AND oi.store_id=$3 FOR UPDATE
        `, [item.orderItemId, orderId, store.id]);
        if (!eligible || Number(eligible.remaining) < item.quantity) throw new ConflictException('Return quantity exceeds the eligible quantity');
      }
      const returnNumber = `${order.order_number}-R${Date.now().toString(36).toUpperCase()}`;
      const { rows: [created] } = await client.query(`
        INSERT INTO sales.returns(store_id,order_id,return_number,reason)
        VALUES($1,$2,$3,$4) RETURNING *
      `, [store.id, orderId, returnNumber, text(body.reason, 'reason', 1000)]);
      for (const item of items) {
        await client.query(`
          INSERT INTO sales.return_items(store_id,return_id,order_item_id,quantity,resolution)
          VALUES($1,$2,$3,$4,$5)
        `, [store.id, created.id, item.orderItemId, item.quantity, item.resolution]);
      }
      await enqueueOrderEvent(client, store.id, orderId, 'return.requested');
      return { ...created, items };
    });
  }
}
