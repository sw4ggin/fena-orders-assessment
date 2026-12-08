import { formatPercent, MAX_QUANTITY_PER_LINE, type QuoteDto } from '@fena/shared';
import { useRef, useState } from 'react';
import type { CartLine } from '../App';
import { ErrorBanner, Money, Notice } from '../components/ui';
import { api, ApiRequestError, describeError, newIdempotencyKey } from '../lib/api';
import { useLoad } from '../lib/hooks';
import { navigate } from '../lib/router';

interface Props {
  email: string;
  cart: CartLine[];
  setCart: (v: CartLine[] | ((prev: CartLine[]) => CartLine[])) => void;
}

const COUPON_ERRORS = new Set(['COUPON_NOT_FOUND', 'COUPON_EXPIRED', 'COUPON_NOT_APPLICABLE']);

/**
 * Cart and checkout. Totals always come from the server (POST /orders/quote); the page never computes money.
 */
export function CheckoutPage({ email, cart, setCart }: Props) {
  const [couponDraft, setCouponDraft] = useState('');
  const [coupon, setCoupon] = useState<string | undefined>();
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<unknown>();

  const products = useLoad(email ? () => api.products(email) : null, [email]);
  const names = new Map(products.data?.map((p) => [p.id, p.name]));
  const request = { email, lines: cart, couponCode: coupon };
  const signature = JSON.stringify(request);
  const quote = useLoad<QuoteDto>(email && cart.length > 0 ? () => api.quote(request) : null, [
    signature,
  ]);

  // One key per distinct checkout: a retry after a timeout replays the same order instead of creating
  // a second one; changing the cart, coupon or customer starts a new key.
  const key = useRef({ signature, value: newIdempotencyKey() });
  if (key.current.signature !== signature) key.current = { signature, value: newIdempotencyKey() };

  if (!email) return <Notice>Enter a customer email at the top to check out.</Notice>;
  if (cart.length === 0) {
    return (
      <>
        <h1>Cart</h1>
        <p>
          Your cart is empty. <a href="#/">Browse the shop</a>
        </p>
      </>
    );
  }

  const setQty = (productId: string, quantity: number) =>
    setCart((prev) =>
      quantity <= 0
        ? prev.filter((l) => l.productId !== productId)
        : prev.map((l) => (l.productId === productId ? { ...l, quantity } : l)),
    );

  const quoteError = quote.error instanceof ApiRequestError ? quote.error : undefined;
  const couponError = quoteError && COUPON_ERRORS.has(quoteError.code) ? quoteError.message : null;
  const otherError = quote.error && !couponError ? describeError(quote.error, names) : null;
  const q = quote.error ? undefined : quote.data;

  async function placeOrder() {
    setPlacing(true);
    setPlaceError(undefined);
    try {
      const order = await api.createOrder(request, key.current.value);
      setCart([]);
      navigate(`/orders/${order.id}`);
    } catch (e) {
      setPlaceError(e);
      void quote.reload(); // e.g. stock ran out meanwhile: refresh what the customer sees
    } finally {
      setPlacing(false);
    }
  }

  return (
    <>
      <h1>Checkout</h1>
      <p className="muted small">Ordering as {email}</p>

      <section className="card">
        <h2>Items</h2>
        <ul className="cart-lines">
          {cart.map((l) => {
            const priced = q?.lines.find((x) => x.productId === l.productId);
            return (
              <li key={l.productId}>
                <span className="cart-name">{names.get(l.productId) ?? l.productId}</span>
                <span className="qty">
                  <button
                    type="button"
                    className="btn btn-small btn-ghost"
                    aria-label={`One less ${names.get(l.productId) ?? l.productId}`}
                    onClick={() => setQty(l.productId, l.quantity - 1)}
                  >
                    −
                  </button>
                  <span aria-label="quantity">{l.quantity}</span>
                  <button
                    type="button"
                    className="btn btn-small btn-ghost"
                    aria-label={`One more ${names.get(l.productId) ?? l.productId}`}
                    disabled={l.quantity >= MAX_QUANTITY_PER_LINE}
                    onClick={() => setQty(l.productId, l.quantity + 1)}
                  >
                    +
                  </button>
                </span>
                <span className="cart-amount">
                  {priced ? <Money minor={priced.netMinor} currency={q!.currency} /> : '—'}
                </span>
                <button
                  type="button"
                  className="btn btn-small btn-ghost"
                  onClick={() => setQty(l.productId, 0)}
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card">
        <h2>Coupon</h2>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            setCoupon(couponDraft.trim() || undefined);
          }}
        >
          <input
            aria-label="Coupon code"
            placeholder="e.g. WELCOME10"
            value={couponDraft}
            onChange={(e) => setCouponDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-secondary">
            Apply
          </button>
          {coupon && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                setCoupon(undefined);
                setCouponDraft('');
              }}
            >
              Remove coupon
            </button>
          )}
        </form>
        {couponError && (
          <p className="field-error" role="alert">
            {couponError}
          </p>
        )}
        {q?.coupon && (
          <p className="small ok-text">
            {q.coupon.code} applied: {formatPercent(q.coupon.discountBp)} off
            {q.coupon.category ? ` ${q.coupon.category}` : ''}
          </p>
        )}
      </section>

      <section className="card">
        <h2>Summary</h2>
        <ErrorBanner>{otherError}</ErrorBanner>
        {quote.loading && !q && !quote.error && <p className="muted">Calculating…</p>}
        {q && <Totals quote={q} />}
        <ErrorBanner>{placeError ? describeError(placeError, names) : null}</ErrorBanner>
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={!q || quote.loading || placing}
          onClick={() => void placeOrder()}
        >
          {placing ? 'Placing order…' : 'Place order'}
        </button>
        <p className="muted small">
          Stock is reserved when you place the order. You then have{' '}
          {/* the window is the server's ORDER_TTL_SECONDS; the order page shows the real deadline */}
          a limited time to pay.
        </p>
      </section>
    </>
  );
}

function Totals({ quote: q }: { quote: QuoteDto }) {
  const m = (minor: number) => <Money minor={minor} currency={q.currency} />;
  return (
    <dl className="totals">
      <dt>Subtotal</dt>
      <dd>{m(q.subtotalMinor)}</dd>
      {q.discountMinor > 0 && (
        <>
          <dt>Discount{q.coupon ? ` (${q.coupon.code})` : ''}</dt>
          <dd>−{m(q.discountMinor)}</dd>
        </>
      )}
      <dt>
        VAT ({q.deliveryCountry} {formatPercent(q.vatRateBp)})
      </dt>
      <dd>{m(q.vatMinor)}</dd>
      <dt className="total">Total</dt>
      <dd className="total" data-testid="total">
        {m(q.totalMinor)}
      </dd>
    </dl>
  );
}
