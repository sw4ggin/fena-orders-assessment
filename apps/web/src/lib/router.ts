import { useEffect, useState } from 'react';

/**
 * Hash routing (#/checkout, #/orders/<id>): five pages do not need a router dependency, and hash URLs
 * work with any static file server without rewrite rules.
 */
export type Route =
  | { page: 'catalog' }
  | { page: 'checkout' }
  | { page: 'orders' }
  | { page: 'order'; id: string }
  | { page: 'dev' }
  | { page: 'not-found' };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#/, '') || '/';
  if (path === '/') return { page: 'catalog' };
  if (path === '/checkout') return { page: 'checkout' };
  if (path === '/orders') return { page: 'orders' };
  if (path === '/dev') return { page: 'dev' };
  const m = /^\/orders\/([^/]+)$/.exec(path);
  if (m) {
    try {
      return { page: 'order', id: decodeURIComponent(m[1]!) };
    } catch {
      return { page: 'not-found' }; // malformed %-encoding must not crash the app
    }
  }
  return { page: 'not-found' };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseRoute(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export const navigate = (path: string): void => {
  window.location.hash = path;
};
