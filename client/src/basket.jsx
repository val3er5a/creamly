import { Link } from 'react-router';
import { useBasket } from './basket-state.jsx';
import { LoadState, portionLabel, ProductCard, ProductImage } from './shop.jsx';
import { amount, money } from './money.js';

function CartLine({ item, cart }) {
  const label = item.name ?? 'Недоступная фасовка №' + item.variantId;
  const destination = '/products/' + item.id + '?variant=' + item.variantId;
  const change = (quantity) => cart.changeCart(item.variantId, quantity, item.quantity);

  return (
    <li className="cart-line">
      <div className="cart-photo"><ProductImage product={{ ...item, name: label }} /></div>
      <div className="cart-line-name">
        <h2>{item.available ? <Link to={destination}>{label}</Link> : label}</h2>
        {item.portion && <p>{portionLabel(item)}</p>}
        {!item.available && <p className="field-error">Сейчас недоступно</p>}
      </div>
      <strong className="cart-line-price">{item.available ? money(amount(item.price, item.quantity)) : '—'}</strong>
      <div className="quantity" aria-label={'Количество · ' + label}>
        <button type="button" disabled={!cart.canEdit || !item.available || item.quantity <= 1}
          aria-label={'Уменьшить количество: ' + label} onClick={() => change(item.quantity - 1)}>−</button>
        <span aria-label="Количество">{item.quantity}</span>
        <button type="button" disabled={!cart.canEdit || !item.available || item.quantity >= 99}
          aria-label={'Увеличить количество: ' + label} onClick={() => change(item.quantity + 1)}>+</button>
      </div>
      <button type="button" className="link-button cart-remove" disabled={!cart.canEdit} aria-label={'Удалить: ' + label}
        onClick={() => change(0)}>Удалить</button>
    </li>
  );
}

export function Cart() {
  const { cart, buyer, local, user, busy } = useBasket();
  const available = cart.items.filter((item) => item.available);
  const total = available.reduce((sum, item) => sum + amount(item.price, item.quantity), 0n);
  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0);

  return (
    <>
      <div className="page-heading"><h1>Корзина</h1>{count > 0 && <p>Товаров: {count}</p>}</div>
      {user === undefined && <p className="notice" role="status">Загружаем корзину…</p>}
      {user && !buyer && <p className="notice">Корзина доступна в аккаунте покупателя.</p>}
      {cart.guestLocked && <p className="notice">Войдите в аккаунт, чтобы закончить перенос корзины.</p>}
      {cart.transferring && <p className="notice" role="status">Переносим гостевую корзину…</p>}
      {cart.mergeError && (
        <div className="notice">
          <p>Позиции гостевой корзины сохранены в браузере.</p>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => cart.merge(cart.mergeError.code === 'CART_CHANGED')}>
            {cart.mergeError.code === 'CART_CHANGED' ? 'Объединить с текущей корзиной' : 'Повторить перенос'}
          </button>
        </div>
      )}
      <LoadState resource={cart.resource} loading="Загружаем позиции корзины…" />
      {(buyer || local) && !cart.resource.loading && !cart.resource.error && (
        cart.items.length ? (
          <div className="cart-layout">
            <div>
              <ul className="cart-lines">{cart.items.map((item) => <CartLine key={item.variantId} item={item} cart={cart} />)}</ul>
              <Link to="/catalog" className="text-link cart-continue">← Продолжить покупки</Link>
            </div>
            <aside className="cart-summary">
              <h2>Ваш заказ</h2>
              <p><span>Товары ({available.reduce((sum, item) => sum + item.quantity, 0)})</span><strong>{money(total)}</strong></p>
              <p className="cart-total"><span>Итого</span><strong>{money(total)}</strong></p>
              {available.length !== cart.items.length && <small>В сумму входят доступные позиции.</small>}
              {local && <><Link to="/login" state={{ returnTo: '/cart' }} className="primary-button">Войти в аккаунт</Link>
                <small>После входа товары перенесутся в корзину аккаунта.</small></>}
              {buyer && cart.canEdit && !cart.mergeError && available.length === cart.items.length
                ? <Link to="/checkout" className="primary-button">Оформить заказ</Link>
                : buyer && <button type="button" className="primary-button" disabled>Оформить заказ</button>}
              {buyer && available.length < cart.items.length && <small>Удалите недоступные позиции перед оформлением.</small>}
            </aside>
          </div>
        ) : <div className="notice"><p>В корзине пока пусто.</p><Link className="text-link" to="/catalog">Перейти в каталог</Link></div>
      )}
    </>
  );
}

export function Favorites() {
  const { buyer, local, user, favorites } = useBasket();
  return (
    <>
      <div className="page-heading"><h1>Избранное</h1></div>
      {user === undefined && <p className="notice" role="status">Загружаем избранное…</p>}
      {local && <div className="notice"><p>Войдите, чтобы сохранять любимые товары.</p>
        <Link className="primary-button" to="/login" state={{ returnTo: '/favorites' }}>Войти в аккаунт</Link></div>}
      {user && !buyer && <p className="notice">Избранное доступно в аккаунте покупателя.</p>}
      <LoadState resource={favorites} loading="Загружаем избранное…" />
      {favorites.data?.products.length === 0 && <div className="notice"><p>В избранном пока пусто.</p>
        <Link className="text-link" to="/catalog">Перейти в каталог</Link></div>}
      {favorites.data?.products.length > 0 && <div className="favorites-grid">
        {favorites.data.products.map((product) => <ProductCard key={product.id} product={product} />)}
      </div>}
    </>
  );
}
