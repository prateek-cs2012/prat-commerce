import { ServiceUnavailableException } from '@nestjs/common';

export type PaymentOrder = { id: string; orderNumber: string; totalMinor: number; currency: string };
export type PaymentAdapter = { providerCode: string; config: Record<string, unknown>; secretReference?: string | null };

export interface CaptureResult {
  reference: string;
  providerStatus: string;
  response: Record<string, unknown>;
}

export interface RefundResult {
  reference: string;
  providerStatus: string;
  response: Record<string, unknown>;
}

export async function capturePayment(order: PaymentOrder, adapter: PaymentAdapter): Promise<CaptureResult> {
  if (adapter.providerCode === 'payment.demo') {
    return { reference: `demo_${order.id}`, providerStatus: 'captured', response: { mode: 'demo' } };
  }
  if (adapter.providerCode !== 'payment.http') throw new ServiceUnavailableException('Payment provider is unsupported');
  const endpoint = typeof adapter.config.endpoint === 'string' ? adapter.config.endpoint : process.env.PAYMENT_API_URL;
  if (!endpoint) throw new ServiceUnavailableException('Payment provider endpoint is not configured');
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': order.id,
        ...(process.env.PAYMENT_API_TOKEN ? { Authorization: `Bearer ${process.env.PAYMENT_API_TOKEN}` } : {}),
      },
      body: JSON.stringify({
        orderId: order.id,
        orderNumber: order.orderNumber,
        amountMinor: order.totalMinor,
        currency: order.currency,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = await response.json() as Record<string, unknown>;
    if (!response.ok || typeof payload.reference !== 'string' || !payload.reference) throw new Error('Invalid provider response');
    return { reference: payload.reference, providerStatus: String(payload.status ?? 'captured'), response: payload };
  } catch {
    throw new ServiceUnavailableException('Payment provider could not capture the payment');
  }
}

export async function refundPayment(
  payment: { id: string; providerPaymentId: string; amountMinor: number; currency: string; reason: string },
  adapter: PaymentAdapter,
): Promise<RefundResult> {
  if (adapter.providerCode === 'payment.demo') {
    return { reference: `demo_refund_${payment.id}`, providerStatus: 'succeeded', response: { mode: 'demo' } };
  }
  if (adapter.providerCode !== 'payment.http') throw new ServiceUnavailableException('Payment provider is unsupported');
  const endpoint = typeof adapter.config.refundEndpoint === 'string'
    ? adapter.config.refundEndpoint
    : (process.env.PAYMENT_REFUND_API_URL || undefined);
  if (!endpoint) throw new ServiceUnavailableException('Payment refund endpoint is not configured');
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `refund:${payment.id}:${payment.amountMinor}`,
        ...(process.env.PAYMENT_API_TOKEN ? { Authorization: `Bearer ${process.env.PAYMENT_API_TOKEN}` } : {}),
      },
      body: JSON.stringify(payment),
      signal: AbortSignal.timeout(10_000),
    });
    const payload = await response.json() as Record<string, unknown>;
    if (!response.ok || typeof payload.reference !== 'string' || !payload.reference) throw new Error('Invalid provider response');
    return { reference: payload.reference, providerStatus: String(payload.status ?? 'succeeded'), response: payload };
  } catch {
    throw new ServiceUnavailableException('Payment provider could not refund the payment');
  }
}
