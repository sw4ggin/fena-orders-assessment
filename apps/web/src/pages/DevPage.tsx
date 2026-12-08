import { useState } from 'react';
import { Badge, ErrorBanner, formatDateTime, Money, shortId } from '../components/ui';
import { api, ApiRequestError, describeError } from '../lib/api';
import { useLoad } from '../lib/hooks';

/**
 * Developer/ops view (GET /api/dev/*): the email outbox with dead letters, the fake provider's mailbox,
 * and refunds, with re-drive buttons. Off when the API runs with NODE_ENV=production.
 */
export function DevPage() {
  const emails = useLoad(
    () => api.devEmails(),
    [],
    () => 3000,
  );
  const refunds = useLoad(
    () => api.devRefunds(),
    [],
    () => 3000,
  );
  const [actionError, setActionError] = useState<unknown>();

  const disabled = [emails.error, refunds.error].some(
    (e) => e instanceof ApiRequestError && e.status === 404,
  );
  if (disabled) {
    return (
      <>
        <h1>Mailbox</h1>
        <ErrorBanner>
          The dev endpoints are switched off on this server (ENABLE_DEV_ENDPOINTS /
          NODE_ENV=production).
        </ErrorBanner>
      </>
    );
  }

  async function redrive(action: () => Promise<unknown>) {
    setActionError(undefined);
    try {
      await action();
    } catch (e) {
      setActionError(e);
    }
    await Promise.all([emails.reload(), refunds.reload()]);
  }

  return (
    <>
      <h1>Mailbox</h1>
      <p className="muted small">
        Developer view: the confirmation email queue, the fake email provider&apos;s inbox and
        refunds. Updates every 3 seconds.
      </p>
      <ErrorBanner>{actionError ? describeError(actionError) : null}</ErrorBanner>
      <ErrorBanner>
        {emails.error || refunds.error ? describeError(emails.error ?? refunds.error) : null}
      </ErrorBanner>

      <section className="card">
        <h2>Email queue</h2>
        {emails.data?.outbox.length === 0 && <p className="muted">No emails yet: pay an order.</p>}
        <ul className="dev-list">
          {emails.data?.outbox.map((e) => (
            <li key={e.id}>
              <div className="row">
                <a href={`#/orders/${e.orderId}`}>Order {shortId(e.orderId)}</a>
                <Badge status={e.status} label={e.status} />
              </div>
              <p className="small muted">
                {e.attempts} attempt{e.attempts === 1 ? '' : 's'}
                {e.status === 'pending' && e.attempts > 0 && (
                  <> · next try {formatDateTime(e.nextAttemptAt)}</>
                )}
                {e.sentAt && <> · sent {formatDateTime(e.sentAt)}</>}
              </p>
              {e.lastError && e.status !== 'sent' && (
                <p className="small error-text">{e.lastError}</p>
              )}
              {e.status === 'dead' && (
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => void redrive(() => api.retryEmail(e.id))}
                >
                  Re-drive
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Inbox (fake provider)</h2>
        {emails.data?.mailbox.length === 0 && <p className="muted">Nothing delivered yet.</p>}
        <ul className="dev-list">
          {emails.data?.mailbox.map((m) => (
            <li key={m.messageKey}>
              <details>
                <summary>
                  <strong>{m.subject}</strong>
                  <span className="small muted">
                    {' '}
                    to {m.to} · {formatDateTime(m.sentAt)}
                  </span>
                </summary>
                <pre className="email-body">{m.body}</pre>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Refunds</h2>
        {refunds.data?.length === 0 && <p className="muted">No refunds yet.</p>}
        <ul className="dev-list">
          {refunds.data?.map((r) => (
            <li key={r.id}>
              <div className="row">
                <a href={`#/orders/${r.orderId}`}>
                  Order {shortId(r.orderId)}: <Money minor={r.amountMinor} currency={r.currency} />
                </a>
                <Badge status={r.status} label={r.status} />
              </div>
              <p className="small muted">
                {r.attempts} attempt{r.attempts === 1 ? '' : 's'} · requested{' '}
                {formatDateTime(r.requestedAt)}
              </p>
              {r.lastError && r.status !== 'succeeded' && (
                <p className="small error-text">{r.lastError}</p>
              )}
              {r.status === 'failed' && (
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => void redrive(() => api.retryRefund(r.id))}
                >
                  Re-drive
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
