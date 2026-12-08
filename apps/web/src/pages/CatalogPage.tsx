import { MAX_QUANTITY_PER_LINE, type ProductDto } from '@fena/shared';
import { useState } from 'react';
import type { CartLine } from '../App';
import { ErrorBanner, Money, Notice } from '../components/ui';
import { api, describeError } from '../lib/api';
import { useLoad } from '../lib/hooks';

interface Props {
  email: string;
  cart: CartLine[];
  setCart: (f: (prev: CartLine[]) => CartLine[]) => void;
}

export function CatalogPage({ email, cart, setCart }: Props) {
  const products = useLoad(email ? () => api.products(email) : null, [email]);

  if (!email) {
    return (
      <Notice>
        Enter a customer email at the top (try <strong>alice@example.com</strong>) to see prices in
        that customer&apos;s currency.
      </Notice>
    );
  }

  const inCart = (id: string) => cart.find((l) => l.productId === id)?.quantity ?? 0;
  const add = (productId: string, quantity: number) =>
    setCart((prev) => {
      const current = prev.find((l) => l.productId === productId);
      if (!current) return [...prev, { productId, quantity }];
      return prev.map((l) =>
        l.productId === productId
          ? { ...l, quantity: Math.min(MAX_QUANTITY_PER_LINE, l.quantity + quantity) }
          : l,
      );
    });

  return (
    <>
      <h1>Shop</h1>
      <ErrorBanner>{products.error ? describeError(products.error) : null}</ErrorBanner>
      {products.loading && !products.data && <p className="muted">Loading products…</p>}
      <div className="grid">
        {products.data?.map((p) => (
          <ProductCard key={p.id} product={p} inCart={inCart(p.id)} onAdd={(q) => add(p.id, q)} />
        ))}
      </div>
    </>
  );
}

function ProductCard({
  product: p,
  inCart,
  onAdd,
}: {
  product: ProductDto;
  inCart: number;
  onAdd: (quantity: number) => void;
}) {
  const [qty, setQty] = useState(1);
  const offer = p.forCustomer;
  const max = Math.max(1, MAX_QUANTITY_PER_LINE - inCart);

  return (
    <article className="card product">
      <div className="product-head">
        <h2>{p.name}</h2>
        {p.category && <span className="tag">{p.category}</span>}
      </div>
      <p className="muted">{p.shortDescription}</p>
      <p className="price">
        {offer?.unitPriceMinor != null ? (
          <>
            <Money minor={offer.unitPriceMinor} currency={offer.currency} />{' '}
            <span className="muted small">excl. VAT</span>
          </>
        ) : (
          <span className="muted">Not sold in {offer?.currency}</span>
        )}
      </p>
      <p className="small">
        <StockText product={p} />
      </p>
      {offer?.purchasable ? (
        <div className="add-row">
          <input
            type="number"
            min={1}
            max={max}
            value={qty}
            aria-label={`Quantity of ${p.name}`}
            onChange={(e) =>
              setQty(Math.min(max, Math.max(1, Math.floor(Number(e.target.value)) || 1)))
            }
          />
          <button
            type="button"
            className="btn"
            onClick={() => onAdd(qty)}
            disabled={inCart >= MAX_QUANTITY_PER_LINE}
          >
            Add to cart
          </button>
        </div>
      ) : (
        // Out of stock is already said by the stock line above.
        offer?.reason === 'NOT_PRICED' && (
          <p className="small unavailable">Not available in your currency</p>
        )
      )}
      {inCart > 0 && <p className="small muted">{inCart} in your cart</p>}
    </article>
  );
}

function StockText({ product: p }: { product: ProductDto }) {
  if (p.inStock > 0) return <>{p.inStock} in stock</>;
  if (p.allowSellingWhenOutOfStock) return <>Available to order (ships when restocked)</>;
  return <>Out of stock</>;
}
