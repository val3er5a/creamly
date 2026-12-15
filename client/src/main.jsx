import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from 'react-router';
import '@fontsource-variable/nunito';
import { AccountForm } from './account.jsx';
import { api, authRequest } from './api.js';
import { BasketProvider, useBasket } from './basket-state.jsx';
import { Cart, Favorites } from './basket.jsx';
import { BuyerAccount, BuyerOrder, Checkout } from './orders.jsx';
import { Administration } from './admin.jsx';
import { Catalog, Home, Product } from './catalog.jsx';
import { Search } from './shop.jsx';
import './styles.css';
import './basket.css';
import './orders.css';

function Header({ user, logout, busy, compact }) {
  const { cart } = useBasket();
  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <header className={'site-header' + (compact ? ' compact-header' : '')}>
      <div className="site-header-inner wrap">
        <Link className="brand" to="/" aria-label="Creamly, главная">
          <strong>Creamly</strong>
          <small>мороженое счастья</small>
        </Link>
        <nav className="main-nav" aria-label="Разделы магазина">
          <NavLink to="/" end>Главная</NavLink>
          <NavLink to="/catalog">Каталог</NavLink>
          <NavLink to="/about">О магазине</NavLink>
          <NavLink className="favorites-nav" to="/favorites" aria-label="Избранное" title="Избранное"><span aria-hidden="true">♡</span></NavLink>
        </nav>
        <Search label="Поиск по магазину" placeholder="Поиск мороженого" />
        <div className="header-account">
          {user ? (
            <>{user.role === 'buyer'
              ? <Link className="signed-name text-link" title={user.name} aria-label="Личный кабинет" to="/account">{user.name}</Link>
              : <Link className="text-link" to="/admin">Админка</Link>}
              <button type="button" className="link-button" disabled={busy} onClick={logout}>Выйти</button></>
          ) : <Link className="text-link" to="/login">Войти</Link>}
        </div>
        <NavLink to="/cart" className="cart-button" aria-label={count ? 'Корзина · ' + count : 'Корзина'}>
          <span className="cart-icon" aria-hidden="true" /><span>Корзина</span>{count > 0 && <span className="cart-count">{count}</span>}
        </NavLink>
      </div>
    </header>
  );
}

function MobileNav({ user, logout, busy }) {
  const { cart } = useBasket();
  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <nav className="mobile-nav" aria-label="Мобильная навигация">
      <NavLink to="/" end><span aria-hidden="true">⌂</span>Главная</NavLink>
      <NavLink to="/catalog"><span aria-hidden="true">▦</span>Каталог</NavLink>
      <NavLink to="/favorites"><span aria-hidden="true">♡</span>Избранное</NavLink>
      <NavLink to="/cart" aria-label={count ? 'Корзина · ' + count : 'Корзина'}><span aria-hidden="true" className="cart-icon" />Корзина</NavLink>
      {user?.role === 'buyer' ? <NavLink to="/account"><span aria-hidden="true">♙</span>Профиль</NavLink> : user
        ? <NavLink to="/admin"><span aria-hidden="true">▦</span>Админка</NavLink>
        : <NavLink to="/login"><span aria-hidden="true">♙</span>Профиль</NavLink>}
    </nav>
  );
}

function About() {
  return (
    <article className="about">
      <div className="page-heading"><h1>О магазине</h1></div>
      <p>Creamly — магазин мороженого, фруктовых сорбетов и эскимо. Сравнить вкусы и фасовки можно в каталоге, а состав каждого десерта указан в карточке товара.</p>
      <Link to="/catalog" className="primary-button">Смотреть каталог <span aria-hidden="true">→</span></Link>
    </article>
  );
}

function App() {
  const { pathname } = useLocation();
  const [user, setUser] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const request = new AbortController();
    api('/auth/me', { signal: request.signal }).then(
      (data) => {
        if (!request.signal.aborted) setUser((current) => current === undefined ? data.user : current);
      },
      () => {
        if (!request.signal.aborted) setUser((current) => current === undefined ? null : current);
      },
    );
    return () => request.abort();
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
    const title = { '/catalog': 'Каталог', '/about': 'О магазине', '/login': 'Вход', '/register': 'Регистрация', '/cart': 'Корзина', '/favorites': 'Избранное', '/checkout': 'Оформление заказа', '/account': 'Личный кабинет' }[pathname];
    document.title = title ? title + ' — Creamly' : 'Creamly';
  }, [pathname]);

  async function logout() {
    setBusy(true);
    setNotice('');
    try {
      await authRequest('logout');
      setUser(null);
    } catch (error) {
      if (error.status === 401) setUser(null);
      else setNotice(error.message || 'Не удалось выйти из аккаунта.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <BasketProvider key={user === undefined ? 'loading' : user?.id ?? 'guest'} user={user}>
      <Storefront pathname={pathname} user={user} setUser={setUser} logout={logout} busy={busy} notice={notice} />
    </BasketProvider>
  );
}

function Storefront({ pathname, user, setUser, logout, busy, notice }) {
  const basket = useBasket();
  const blocked = busy || basket.busy;
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return <Routes><Route path="/admin/*" element={<Administration user={user} logout={logout} busy={blocked} notice={notice} />} /></Routes>;
  }
  return (
    <>
      <a className="skip-link" href="#main">К содержанию</a>
      <Header user={user} logout={logout} busy={blocked} compact={pathname === '/cart' || pathname.startsWith('/products/')} />
      <main className="wrap content" id="main">
        {notice && <p className="notice" role="alert">{notice}</p>}
        {basket.notice && <p className={basket.notice.error ? 'notice' : 'basket-notice'}
          role={basket.notice.error ? 'alert' : 'status'}>{basket.notice.message}</p>}
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/catalog" element={<Catalog />} />
          <Route path="/products/:id" element={<Product key={pathname} />} />
          <Route path="/about" element={<About />} />
          <Route path="/cart" element={<Cart />} />
          <Route path="/favorites" element={<Favorites />} />
          <Route path="/checkout" element={<Checkout />} />
          <Route path="/account" element={<BuyerAccount logout={logout} busy={blocked} />} />
          <Route path="/orders/:id" element={<BuyerOrder />} />
          <Route path="/login" element={<AccountForm key="login" user={user} setUser={setUser} />} />
          <Route path="/register" element={<AccountForm key="register" register user={user} setUser={setUser} />} />
          <Route path="*" element={<div className="page-heading"><h1>Страница не найдена</h1><Link className="text-link" to="/catalog">Перейти в каталог</Link></div>} />
        </Routes>
      </main>
      <footer className="site-footer wrap">
        <Link className="footer-brand" to="/">Creamly</Link>
        <nav aria-label="Ссылки в подвале"><Link to="/catalog">Каталог</Link><Link to="/favorites">Избранное</Link>
          {user?.role === 'buyer' && <Link to="/account">Личный кабинет</Link>}<Link to="/about">О магазине</Link></nav>
      </footer>
      <MobileNav user={user} logout={logout} busy={blocked} />
    </>
  );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><App /></BrowserRouter>);
