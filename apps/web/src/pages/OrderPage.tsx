import { formatPercent, type OrderDto, type PaymentOutcome } from '@fena/shared';
import { useRef, useState } from 'react';
import { Badge, ErrorBanner, formatDateTime, Money, shortId } from '../components/ui';
import { api, ApiRequestError, describeError, newIdempotencyKey } from '../lib/api';
import { useLoad, useNow } from '../lib/hooks';
import {
  allowedActions,
  formatCountdown,
  needsPolling,
  secondsUntil,
  statusText,
} from '../lib/order-rules';

const POLL_MS = 2000;

export function OrderPage({ id }: { id: string }) {
  const clockOffset = useRef(0);
  const order = useLoad(
    async () => {
      const r = await api.order(id);
      // Server time minus client time, so a wrong client clock does not distort the countdown.
      if (r.serverDate) clockOffset.current = r.serverDate.getTime() - Date.now();
      return r.data;
    },
    [id],
    (o) => (o && needsPolling(o) ? POLL_MS : null),
  );
  const now = useNow();

  if (order.error && !order.data) {
    const notFound = order.error instanceof ApiRequestError && order.error.status === 404;
    return (
      <>
        <ErrorBanner>{notFound ? 'Order not found.' : describeError(order.error)}</ErrorBanner>
        <a href="#/orders">Back to my orders</a>
      </>
    );
  }
  if (!order.data) return <p className="muted">Loading order…</p>;

  const o = order.data;
  const secondsLeft = secondsUntil(o.expiresAt, now + clockOffset.current);
  return (
    <>
      <p className="small">
        <a href="#/orders">← My orders</a>
      </p>
      <h1>Order {shortId(o.id)}</h1>
      {order.error ? (
        <ErrorBanner>
          Could not refresh the order ({describeError(order.error)}). Retrying…
        </ErrorBanner>
      ) : null}
      <OrderStatusCard order={o} secondsLeft={secondsLeft} />
      <OrderActions order={o} secondsLeft={secondsLeft} onChanged={() => void order.reload()} />
      <OrderLines order={o} />
      <AfterPayment order={o} />
    </>
  );
}

function OrderStatusCard({ order: o, secondsLeft }: { order: OrderDto; secondsLeft: number }) {
  const unpaid = o.status === 'pending_payment';
  return (
    <section className="card status-card">
      <div className="badges">
        <Badge status={o.status} />
        {/* e.g. refunded/refunded would say the same thing twice */}
        {statusText(o.paymentStatus) !== statusText(o.status) && <Badge status={o.paymentStatus} />}
      </div>
      {unpaid &&
        (secondsLeft > 0 ? (
          <p className="countdown" aria-live="polite">
            Time left to pay:{' '}
            <strong data-testid="countdown">{formatCountdown(secondsLeft)}</strong>
          </p>
        ) : (
          <p className="countdown expired">
            The payment window has closed. This order is being cancelled and its items released.
          </p>
        ))}
      {o.paymentStatus === 'failed' && unpaid && secondsLeft > 0 && (
        <p className="small">Your last payment was declined. You can try again.</p>
      )}
      {o.paymentStatus === 'expired' && <p className="small">Not paid in time; items released.</p>}
      {o.paymentStatus === 'cancelled' && <p className="small">You cancelled this order.</p>}
      <p className="small muted">
        Placed {formatDateTime(o.createdAt)} · {o.customerEmail}
        {o.paidAt && <> · Paid {formatDateTime(o.paidAt)}</>}
      </p>
    </section>
  );
}

/** The buttons a customer may use now; the server enforces the same rules (and wins races). */
export function OrderActions({
  order: o,
  secondsLeft,
  onChanged,
}: {
  order: OrderDto;
  secondsLeft: number;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  // Kept until the server gives a definite answer, so a retry after a network error cannot pay twice.
  const payKey = useRef<{ outcome: PaymentOutcome; key: string } | null>(null);
  const can = allowedActions(o, secondsLeft);

  async function run(name: string, action: () => Promise<unknown>) {
    setBusy(name);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
      onChanged();
    }
  }

  const pay = (outcome: PaymentOutcome) =>
    run(outcome === 'success' ? 'pay' : 'decline', async () => {
      if (payKey.current?.outcome !== outcome)
        payKey.current = { outcome, key: newIdempotencyKey() };
      try {
        await api.pay(o.id, outcome, payKey.current.key);
        payKey.current = null;
      } catch (e) {
        if (!(e instanceof ApiRequestError && e.isNetworkError)) payKey.current = null;
        throw e;
      }
    });

  if (!can.pay && !can.cancel && !can.refund) return null;
  return (
    <section className="card">
      <h2>{can.refund ? 'Refund' : 'Payment'}</h2>
      <ErrorBanner>{error ? describeError(error) : null}</ErrorBanner>
      {can.pay && (
        <>
          <p className="small muted">
            Payments are simulated: choose the outcome the payment provider should return.
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!!busy}
              onClick={() => void pay('success')}
            >
              {busy === 'pay' ? 'Paying…' : 'Pay now'}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!!busy}
              onClick={() => void pay('failure')}
            >
              {busy === 'decline' ? 'Paying…' : 'Simulate declined payment'}
            </button>
            {can.cancel && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={!!busy}
                onClick={() => void run('cancel', () => api.cancel(o.id))}
              >
                {busy === 'cancel' ? 'Cancelling…' : 'Cancel order'}
              </button>
            )}
          </div>
        </>
      )}
      {can.refund && (
        <>
          <p className="small muted">
            A full refund of {<Money minor={o.totalMinor} currency={o.currency} />}.
          </p>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!!busy}
            onClick={() => void run('refund', () => api.refund(o.id))}
          >
            {busy === 'refund' ? 'Requesting…' : 'Request refund'}
          </button>
        </>
      )}
    </section>
  );
}

function OrderLines({ order: o }: { order: OrderDto }) {
  const m = (minor: number) => <Money minor={minor} currency={o.currency} />;
  return (
    <section className="card">
      <h2>Items</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th className="num">Qty</th>
              <th className="num">Unit excl. VAT</th>
              <th className="num">Total incl. VAT</th>
            </tr>
          </thead>
          <tbody>
            {o.lines.map((l) => (
              <tr key={l.productId}>
                <td>{l.productName}</td>
                <td className="num">{l.quantity}</td>
                <td className="num">{m(l.unitPriceMinor)}</td>
                <td className="num">{m(l.grossMinor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="totals">
        <dt>Subtotal</dt>
        <dd>{m(o.subtotalMinor)}</dd>
        {o.discountMinor > 0 && (
          <>
            <dt>
              Discount ({o.coupon?.code}, {formatPercent(o.coupon?.discountBp ?? 0)})
            </dt>
            <dd>−{m(o.discountMinor)}</dd>
          </>
        )}
        <dt>
          VAT ({o.deliveryCountry} {formatPercent(o.vatRateBp)})
        </dt>
        <dd>{m(o.vatMinor)}</dd>
        <dt className="total">Total</dt>
        <dd className="total">{m(o.totalMinor)}</dd>
      </dl>
    </section>
  );
}

function AfterPayment({ order: o }: { order: OrderDto }) {
  const email = o.confirmationEmail;
  if (!email && !o.refund) return null;
  return (
    <section className="card">
      <h2>After payment</h2>
      {email && (
        <div className="row" data-testid="email-status">
          <span>Confirmation email</span>
          {email.status === 'sent' && (
            <Badge status="sent" label={`Sent ${formatDateTime(email.sentAt!)}`} />
          )}
          {email.status === 'pending' && (
            <Badge
              status="pending"
              label={
                email.attempts === 0 ? 'Sending…' : `Retrying (attempt ${email.attempts} failed)`
              }
            />
          )}
          {email.status === 'dead' && <Badge status="dead" label="Not delivered" />}
        </div>
      )}
      {email?.status === 'dead' && (
        <p className="small">
          We could not send the email after {email.attempts} attempts. Your order is still
          confirmed. Support can resend it from the <a href="#/dev">mailbox</a>.
        </p>
      )}
      {o.refund && (
        <div className="row">
          <span>
            Refund of <Money minor={o.refund.amountMinor} currency={o.currency} />
          </span>
          {o.refund.status === 'succeeded' && (
            <Badge status="succeeded" label={`Refunded ${formatDateTime(o.refund.completedAt!)}`} />
          )}
          {o.refund.status === 'pending' && <Badge status="pending" label="In progress" />}
          {o.refund.status === 'failed' && <Badge status="failed" label="Needs attention" />}
        </div>
      )}
      {o.refund?.status === 'failed' && (
        <p className="small">
          The refund failed after {o.refund.attempts} attempts and is waiting for support (re-drive
          it in the <a href="#/dev">mailbox</a> page).
        </p>
      )}
    </section>
  );
}
