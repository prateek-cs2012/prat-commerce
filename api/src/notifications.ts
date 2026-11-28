import { Pool, PoolClient } from 'pg';

export async function enqueueOrderEvent(client: PoolClient, storeId: string, orderId: string, eventKey: string) {
  await client.query(`
    WITH recipients AS (
      SELECT o.user_id,'email'::text AS channel,o.customer_email AS destination
      FROM sales.orders o WHERE o.id=$2 AND o.store_id=$1
      UNION ALL
      SELECT o.user_id,'sms',o.customer_phone FROM sales.orders o WHERE o.id=$2 AND o.store_id=$1
      UNION ALL
      SELECT d.user_id,'push',d.token
      FROM notification.device_endpoints d JOIN sales.orders o ON o.user_id=d.user_id
      WHERE o.id=$2 AND o.store_id=$1 AND d.store_id=$1 AND d.status='active'
    ), adapter AS (
      SELECT si.id FROM integration.store_integrations si
      JOIN integration.provider_catalog pc ON pc.code=si.provider_code
      WHERE si.store_id=$1 AND pc.integration_type='notification' AND si.status IN ('active','test')
      ORDER BY si.is_default DESC,si.priority LIMIT 1
    )
    INSERT INTO notification.messages(
      store_id,integration_id,event_key,aggregate_type,aggregate_id,user_id,channel,destination,
      idempotency_key,payload
    )
    SELECT $1,(SELECT id FROM adapter),$3,'order',$2,r.user_id,r.channel,r.destination,
      $3 || ':' || md5($2::text || ':' || r.channel || ':' || r.destination),
      jsonb_build_object('orderId',$2)
    FROM recipients r WHERE r.destination IS NOT NULL
    ON CONFLICT (store_id,idempotency_key) DO NOTHING
  `, [storeId, orderId, eventKey]);
}

export function startNotificationWorker(pool: Pool) {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const { rows: [job] } = await client.query(`
        SELECT m.*,si.config
        FROM notification.messages m
        LEFT JOIN integration.store_integrations si ON si.id=m.integration_id
        WHERE m.status IN ('queued','failed') AND m.attempts<8 AND m.next_attempt_at<=now()
        ORDER BY m.next_attempt_at,m.created_at LIMIT 1 FOR UPDATE OF m SKIP LOCKED
      `);
      if (job) {
        const config = job.config ?? {};
        const endpoint = typeof config.endpoint === 'string'
          ? config.endpoint
          : process.env[`NOTIFY_${String(job.channel).toUpperCase()}_URL`];
        if (!endpoint) {
          await client.query(`UPDATE notification.messages SET next_attempt_at=now()+interval '30 seconds' WHERE id=$1`, [job.id]);
        } else {
          let delivered = false;
          let providerResponse: Record<string, unknown> = {};
          try {
            const response = await fetch(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Idempotency-Key': job.id,
                ...(process.env.NOTIFY_TOKEN ? { Authorization: `Bearer ${process.env.NOTIFY_TOKEN}` } : {}),
              },
              body: JSON.stringify({
                event: job.event_key,
                channel: job.channel,
                destination: job.destination,
                payload: job.payload,
              }),
              signal: AbortSignal.timeout(5000),
            });
            delivered = response.ok;
            providerResponse = { status: response.status };
          } catch (error) {
            providerResponse = { error: error instanceof Error ? error.message : 'network error' };
          }
          const attempt = job.attempts + 1;
          await client.query(`
            UPDATE notification.messages SET status=$2,attempts=$3,
              sent_at=CASE WHEN $4 THEN now() ELSE sent_at END,
              next_attempt_at=now()+interval '10 seconds'*power(2,$3)
            WHERE id=$1
          `, [job.id, delivered ? 'sent' : 'failed', attempt, delivered]);
          await client.query(`
            INSERT INTO notification.delivery_attempts(message_id,attempt_number,status,provider_response)
            VALUES($1,$2,$3,$4)
          `, [job.id, attempt, delivered ? 'accepted' : 'failed', providerResponse]);
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => {});
      console.error('Notification worker failed', error instanceof Error ? error.message : 'unknown error');
    } finally {
      client?.release();
      running = false;
    }
  }, 2000).unref();
}
