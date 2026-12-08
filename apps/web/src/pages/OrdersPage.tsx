import { Badge, ErrorBanner, formatDateTime, Money, Notice, shortId } from '../components/ui';
import { api, describeError } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { needsPolling } from '../lib/order-rules';

export function OrdersPage({ email }: { email: string }) {
  const orders = useLoad(email ? () => api.orders(email) : null, [email], (list) =>
    list?.some(needsPolling) ? 5000 : null,
  );

  if (!email) return <Notice>Enter a customer email at the top to see their orders.</Notice>;
  return (
    <>
      <h1>My orders</h1>
      <p className="muted small">Orders for {email}, newest first.</p>
      <ErrorBanner>{orders.error ? describeError(orders.error) : null}</ErrorBanner>
      {orders.loading && !orders.data && <p className="muted">Loading…</p>}
      {orders.data?.length === 0 && (
        <p>
          No orders yet. <a href="#/">Start shopping</a>
        </p>
      )}
      <ul className="order-list">
        {orders.data?.map((o) => (
          <li key={o.id}>
            <a href={`#/orders/${o.id}`} className="card order-row">
              <span className="order-id">
                <strong>{shortId(o.id)}</strong>
                <span className="muted small">{formatDateTime(o.createdAt)}</span>
              </span>
              <span className="small">
                {o.itemCount} item{o.itemCount === 1 ? '' : 's'}
              </span>
              <span className="badges">
                <Badge status={o.status} />
                {o.paymentStatus === 'failed' && <Badge status="failed" />}
              </span>
              <span className="order-total">
                <Money minor={o.totalMinor} currency={o.currency} />
              </span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
