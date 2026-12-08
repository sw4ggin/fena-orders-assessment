import { useState } from 'react';
import { CatalogPage } from './pages/CatalogPage';
import { CheckoutPage } from './pages/CheckoutPage';
import { DevPage } from './pages/DevPage';
import { OrderPage } from './pages/OrderPage';
import { OrdersPage } from './pages/OrdersPage';
import { useStoredState } from './lib/hooks';
import { useRoute } from './lib/router';

export interface CartLine {
  productId: string;
  quantity: number;
}

/** Seed customers (seed/customers.json), offered as suggestions. There is no login (DECISIONS: no auth). */
const DEMO_EMAILS = [
  'alice@example.com',
  'brian@example.ie',
  'chloe@example.com',
  'declan@example.ie',
  'emma@example.com',
  'fiona@example.ie',
];

export function App() {
  const route = useRoute();
  const [email, setEmail] = useStoredState('fena.email', '');
  const [cart, setCart] = useStoredState<CartLine[]>('fena.cart', []);
  const items = cart.reduce((n, l) => n + l.quantity, 0);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a href="#/" className="brand">
            Fena Shop
          </a>
          <nav className="nav">
            <a href="#/" className={route.page === 'catalog' ? 'active' : ''}>
              Shop
            </a>
            <a href="#/checkout" className={route.page === 'checkout' ? 'active' : ''}>
              Cart{items > 0 && <span className="count">{items}</span>}
            </a>
            <a
              href="#/orders"
              className={route.page === 'orders' || route.page === 'order' ? 'active' : ''}
            >
              My orders
            </a>
            <a href="#/dev" className={route.page === 'dev' ? 'active' : ''}>
              Mailbox
            </a>
          </nav>
          <CustomerPicker email={email} onChange={setEmail} />
        </div>
      </header>
      <main className="container">
        {route.page === 'catalog' && <CatalogPage email={email} cart={cart} setCart={setCart} />}
        {route.page === 'checkout' && <CheckoutPage email={email} cart={cart} setCart={setCart} />}
        {route.page === 'orders' && <OrdersPage email={email} />}
        {route.page === 'order' && <OrderPage id={route.id} />}
        {route.page === 'dev' && <DevPage />}
        {route.page === 'not-found' && (
          <p>
            Page not found. <a href="#/">Back to the shop</a>
          </p>
        )}
      </main>
    </>
  );
}

function CustomerPicker({ email, onChange }: { email: string; onChange: (e: string) => void }) {
  const [draft, setDraft] = useState(email);
  const dirty = draft.trim().toLowerCase() !== email;
  return (
    <form
      className="picker"
      onSubmit={(e) => {
        e.preventDefault();
        onChange(draft.trim().toLowerCase());
      }}
    >
      <label htmlFor="customer-email">Customer</label>
      <input
        id="customer-email"
        type="email"
        list="demo-emails"
        placeholder="you@example.com"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <datalist id="demo-emails">
        {DEMO_EMAILS.map((e) => (
          <option key={e} value={e} />
        ))}
      </datalist>
      <button type="submit" className="btn btn-small" disabled={!dirty || !draft.trim()}>
        Use
      </button>
    </form>
  );
}
