import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useBasket } from './basket-state.jsx';

const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2, minimumFractionDigits: 0 });

export function priceLabel(price) {
  return rubles.format(Number(price));
}

export function portionLabel({ portion, unit }) {
  return portion + ' ' + (unit === 'ml' ? 'мл' : 'г');
}

export function catalogLink(params) {
  const query = new URLSearchParams(params).toString();
  return '/catalog' + (query ? '?' + query : '');
}

export function Search({ initialValue = '', onSearch, label = 'Найти любимое мороженое', placeholder = 'Найти любимое мороженое…' }) {
  const navigate = useNavigate();

  function submit(event) {
    event.preventDefault();
    const term = new FormData(event.currentTarget).get('q').trim();
    if (onSearch) onSearch(term);
    else navigate(catalogLink(term ? { q: term } : {}));
  }

  return (
    <form className="search" role="search" aria-label={label} onSubmit={submit}>
      <input type="search" name="q" aria-label={label} defaultValue={initialValue} maxLength={100}
        placeholder={placeholder} />
      <button type="submit" aria-label="Найти"><span className="search-icon" aria-hidden="true" /></button>
    </form>
  );
}

export function ProductImage({ product }) {
  const [failedUrl, setFailedUrl] = useState(null);
  if (!product.imageUrl || failedUrl === product.imageUrl) {
    return <span className="image-placeholder">Нет фотографии</span>;
  }
  return <img src={product.imageUrl} alt={product.name} onError={() => setFailedUrl(product.imageUrl)} />;
}

export function ProductCard({ product }) {
  const { cart } = useBasket();
  const destination = '/products/' + product.id + '?variant=' + product.variantId;

  return (
    <article className="product-card">
      <div className="product-card-media">
        <Link to={destination} className="product-image" tabIndex={-1} aria-hidden="true">
          <ProductImage product={product} />
        </Link>
        <FavoriteButton product={product} />
      </div>
      <h3><Link to={destination}>{product.name}</Link></h3>
      <p className="product-portion">{portionLabel(product)}</p>
      <div className="product-card-bottom">
        <strong>{priceLabel(product.price)}</strong>
        <button type="button" className="quick-link" disabled={!cart.canEdit} onClick={() => cart.add(product.variantId)}
          aria-label={'Добавить в корзину: ' + product.name}>+</button>
      </div>
    </article>
  );
}

export function FavoriteButton({ product }) {
  const { buyer, local, busy, favorites, toggleFavorite } = useBasket();
  const { pathname, search } = useLocation();
  const selected = favorites.data?.products.some(({ id }) => id === product.id) ?? false;
  const label = (selected ? 'Убрать из избранного: ' : 'Добавить в избранное: ') + product.name;
  if (local) {
    return <Link className="heart-button" aria-label={label + ' (войти)'} title="Войдите, чтобы сохранить товар"
      to="/login" state={{ returnTo: pathname + search }}><span aria-hidden="true">♡</span></Link>;
  }
  if (!buyer) return null;
  return (
    <button type="button" className="heart-button" aria-label={label} aria-pressed={selected}
      disabled={busy || !favorites.data || favorites.refreshing} onClick={() => toggleFavorite(product.id)}>
      <span aria-hidden="true">{selected ? '♥' : '♡'}</span>
    </button>
  );
}

export function LoadState({ resource, loading, missing }) {
  if (resource.loading) return <p className="notice" role="status">{loading}</p>;
  if (missing && resource.error?.status === 404) return <p className="notice" role="status">{missing}</p>;
  if (resource.error) {
    return (
      <div className="notice" role="alert">
        <p>{resource.error.message}</p>
        <button className="secondary-button" type="button" onClick={resource.retry}>Повторить</button>
      </div>
    );
  }
  return null;
}
