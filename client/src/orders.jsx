import { useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useData, writeApi } from './api.js';
import { useBasket } from './basket-state.jsx';
import { amount, money } from './money.js';
import { LoadState, portionLabel, ProductImage } from './shop.jsx';

export const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
export const statusNames = { new: 'Новый', processing: 'В обработке', completed: 'Выполнен', cancelled: 'Отменён' };

function BuyerOnly({ title, children }) {
  const { buyer, local, user } = useBasket();
  const { pathname } = useLocation();
  if (buyer) return children;
  return (
    <>
      <div className="page-heading"><h1>{title}</h1></div>
      {user === undefined ? <p className="notice" role="status">Загружаем данные…</p> : (
        <div className="notice">
          <p>{local ? 'Войдите в аккаунт покупателя.' : 'Этот раздел доступен покупателям.'}</p>
          {local && <Link className="primary-button" to="/login" state={{ returnTo: pathname }}>Войти в аккаунт</Link>}
        </div>
      )}
    </>
  );
}

function CheckoutField({ label, id, error, children }) {
  return (
    <div className="account-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error && <span className="field-error" id={id + '-error'}>{error}</span>}
    </div>
  );
}

function CheckoutForm() {
  const { user, cart } = useBasket();
  const navigate = useNavigate();
  const transferPending = cart.transferring || Boolean(cart.mergeError);
  const quote = useData(transferPending ? null : '/checkout');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [checkHistory, setCheckHistory] = useState(false);
  const inFlight = useRef(false);
  const items = quote.data?.items ?? [];
  const unavailable = items.some((item) => !item.available);
  const total = items.filter((item) => item.available).reduce((sum, item) => sum + amount(item.price, item.quantity), 0n);
  const canSubmit = quote.data && items.length > 0 && !unavailable && !busy && !checkHistory && !transferPending;

  async function submit(event) {
    event.preventDefault();
    if (!canSubmit || inFlight.current) return;
    inFlight.current = true;
    const contact = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError(null);
    try {
      const { id } = await writeApi('/orders', 'POST', {
        ...contact,
        lastOrderId: quote.data.lastOrderId,
        items: items.map(({ variantId, quantity, price }) => ({ variantId, quantity, price })),
      });
      cart.refresh();
      navigate('/orders/' + id, { replace: true, state: { placed: true } });
    } catch (issue) {
      setError(issue);
      if (issue.code === 'CART_CHANGED') {
        cart.refresh();
        quote.retry();
      } else if (issue.code === 'ORDER_HISTORY_CHANGED' || !issue.status || issue.status >= 500) {
        setCheckHistory(true);
        cart.refresh();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const fields = error?.fields ?? {};
  const accessibility = (id) => ({
    'aria-invalid': fields[id] ? true : undefined,
    'aria-describedby': fields[id] ? id + '-error' : undefined,
  });

  return (
    <>
      <div className="page-heading"><h1>Оформление заказа</h1><p>Проверьте состав заказа и контактные данные.</p></div>
      <div className="checkout-layout">
        <form className="purchase-panel checkout-form" onSubmit={submit}>
          <h2>Данные покупателя</h2>
          <CheckoutField label="Имя" id="name" error={fields.name}>
            <input id="name" name="name" required maxLength={100} autoComplete="name" defaultValue={user.name} {...accessibility('name')} />
          </CheckoutField>
          <CheckoutField label="Телефон" id="phone" error={fields.phone}>
            <input id="phone" name="phone" type="tel" required maxLength={40} autoComplete="tel"
              placeholder="+7 (900) 000-00-00" {...accessibility('phone')} />
          </CheckoutField>
          <CheckoutField label="Комментарий к заказу" id="comment" error={fields.comment}>
            <textarea id="comment" name="comment" maxLength={1000} rows={3} placeholder="Необязательно" {...accessibility('comment')} />
          </CheckoutField>
          {error && <p className="form-error" role="alert">{error.message}</p>}
          {checkHistory ? (
            <div className="notice">
              <p>Перед повторной попыткой проверьте, появился ли заказ в истории.</p>
              <Link to="/account" className="primary-button">Открыть историю заказов</Link>
            </div>
          ) : <button className="primary-button" type="submit" disabled={!canSubmit}>{busy ? 'Сохраняем заказ…' : 'Подтвердить заказ'}</button>}
          <Link className="text-link" to="/cart">← Вернуться в корзину</Link>
        </form>

        <aside className="cart-summary">
          <h2>Состав заказа</h2>
          {transferPending && <p>Сначала завершите перенос товаров в корзине.</p>}
          <LoadState resource={quote} loading="Загружаем состав заказа…" />
          {quote.data && (items.length ? (
            <>
              <ul className="checkout-items">
                {items.map((item) => <li key={item.variantId}>
                  <div className="checkout-photo"><ProductImage product={item} /></div>
                  <div><strong>{item.name}</strong><small>{portionLabel(item)} × {item.quantity}</small></div>
                  <strong>{item.available ? money(amount(item.price, item.quantity)) : 'Недоступно'}</strong>
                </li>)}
              </ul>
              <p className="cart-total"><span>Итого</span><strong>{money(total)}</strong></p>
              {unavailable && <small>Удалите недоступные позиции в корзине перед подтверждением.</small>}
            </>
          ) : <p>Корзина пуста.</p>)}
        </aside>
      </div>
    </>
  );
}

export function Checkout() {
  return <BuyerOnly title="Оформление заказа"><CheckoutForm /></BuyerOnly>;
}

export function Status({ status }) {
  return <span className={'order-status ' + status}>{statusNames[status] ?? status}</span>;
}

function AccountDetails({ logout, busy }) {
  const profile = useData('/profile');
  const history = useData('/orders');
  const user = profile.data?.user;
  return (
    <>
      <div className="page-heading"><h1>Личный кабинет</h1></div>
      <div className="account-orders">
        <section className="purchase-panel">
          <h2>Профиль</h2>
          <LoadState resource={profile} loading="Загружаем профиль…" />
          {user && <dl className="order-facts">
            <div><dt>Имя</dt><dd>{user.name}</dd></div>
            <div><dt>Электронная почта</dt><dd>{user.email}</dd></div>
            {user.phone && <div><dt>Телефон</dt><dd>{user.phone}</dd></div>}
          </dl>}
          <button type="button" className="secondary-button" disabled={busy} onClick={logout}>Выйти из аккаунта</button>
        </section>
        <section className="purchase-panel">
          <h2>История заказов</h2>
          <LoadState resource={history} loading="Загружаем заказы…" />
          {history.data?.orders.length === 0 && <p className="order-empty">У вас пока нет заказов.</p>}
          {history.data?.orders.length > 0 && <ul className="orders-list">
            {history.data.orders.map((order) => <li key={order.id}><Link to={'/orders/' + order.id}>
              <div><strong>Заказ №{order.id}</strong><small>{dateFormat.format(new Date(order.createdAt))}</small></div>
              <Status status={order.status} />
              <strong>{money(amount(order.total))}</strong>
            </Link></li>)}
          </ul>}
        </section>
      </div>
    </>
  );
}

export function BuyerAccount({ logout, busy }) {
  return <BuyerOnly title="Личный кабинет"><AccountDetails logout={logout} busy={busy} /></BuyerOnly>;
}

function OrderContent() {
  const { id } = useParams();
  const { state } = useLocation();
  const resource = useData('/orders/' + encodeURIComponent(id));
  const { order, items } = resource.data ?? {};

  return (
    <>
      <div className="page-heading">
        <Link className="text-link" to="/account">← История заказов</Link>
        <h1>Заказ №{id}</h1>
        {state?.placed && order && <p className="form-success" role="status">Заказ оформлен.</p>}
      </div>
      <LoadState resource={resource} loading="Загружаем заказ…" missing="Заказ не найден." />
      {order && <OrderDetails order={order} items={items} />}
    </>
  );
}

export function OrderDetails({ order, items, children }) {
  return (
      <div className="checkout-layout">
        <section className="purchase-panel">
          <h2>Состав заказа</h2>
          <ul className="checkout-items history-items">
            {items.map((item) => <li key={item.itemId}>
              <div><strong>{item.productName}</strong><small>{portionLabel(item)} × {item.quantity} · {money(amount(item.price))} за шт.</small></div>
              <strong>{money(amount(item.lineTotal))}</strong>
            </li>)}
          </ul>
          <p className="order-total">Итого <strong>{money(amount(order.total))}</strong></p>
        </section>
        <section className="purchase-panel">
          <h2>Данные заказа</h2>
          <dl className="order-facts">
            <div><dt>Статус</dt><dd><Status status={order.status} /></dd></div>
            <div><dt>Дата</dt><dd>{dateFormat.format(new Date(order.createdAt))}</dd></div>
            <div><dt>Имя</dt><dd>{order.name}</dd></div>
            <div><dt>Телефон</dt><dd>{order.phone}</dd></div>
            {order.comment && <div><dt>Комментарий</dt><dd>{order.comment}</dd></div>}
          </dl>
          {children}
        </section>
      </div>
  );
}

export function BuyerOrder() {
  return <BuyerOnly title="Заказ"><OrderContent /></BuyerOnly>;
}
