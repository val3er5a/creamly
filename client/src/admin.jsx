import { useState } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useParams } from 'react-router';
import { useData, writeApi } from './api.js';
import { AdminCategories, AdminProduct, AdminProducts } from './admin-catalog.jsx';
import { AdminFeedback, AdminField, useAdminAction } from './admin-ui.jsx';
import { amount, money } from './money.js';
import { dateFormat, OrderDetails, Status, statusNames } from './orders.jsx';
import { LoadState } from './shop.jsx';
import { AdminReports } from './reports.jsx';
import './admin.css';

function AdminOrders() {
  const [status, setStatus] = useState('');
  const resource = useData('/admin/orders');
  const orders = resource.data?.orders.filter((order) => !status || order.status === status);
  return (
    <>
      <div className="admin-heading"><h1>Заказы</h1></div>
      <label className="admin-filter">
        Статус заказа
        <select aria-label="Статус заказа" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Все статусы</option>
          {Object.entries(statusNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
      <LoadState resource={resource} loading="Загружаем заказы…" />
      {orders?.length === 0 && <p className="notice">Заказы не найдены.</p>}
      {orders?.length > 0 && <ul className="admin-list">
        {orders.map((order) => <li className="admin-record" key={order.id}>
          <div className="admin-record-main"><strong>Заказ №{order.id} · {order.name}</strong>
            <small>{dateFormat.format(new Date(order.createdAt))}</small></div>
          <Status status={order.status} />
          <strong>{money(amount(order.total))}</strong>
          <Link className="text-link" to={'/admin/orders/' + order.id} aria-label={'Открыть заказ №' + order.id}>Подробнее</Link>
        </li>)}
      </ul>}
    </>
  );
}

function AdminOrder() {
  const { id } = useParams();
  const resource = useData('/admin/orders/' + encodeURIComponent(id), true);
  const action = useAdminAction();
  const data = resource.data;
  function submit(event) {
    event.preventDefault();
    const status = new FormData(event.currentTarget).get('status');
    void action.run(async () => {
      try {
        await writeApi('/admin/orders/' + id + '/status', 'PATCH', { status, before: data.order.status });
      } finally {
        resource.retry();
      }
    }, 'Статус заказа сохранён.');
  }
  return (
    <>
      <Link to="/admin/orders" className="text-link">← Заказы</Link>
      <div className="admin-heading"><h1>Заказ №{id}</h1></div>
      <LoadState resource={resource} loading="Загружаем заказ…" missing="Заказ не найден." />
      {data && <OrderDetails order={data.order} items={data.items}>
        {data.nextStatuses.length > 0 ? <form key={data.order.status} className="admin-status-form" onSubmit={submit}>
          <AdminField label="Новый статус">
            <select name="status" aria-label="Новый статус" defaultValue="" required>
              <option value="" disabled>Выберите статус</option>
              {data.nextStatuses.map((status) => <option key={status} value={status}>{statusNames[status]}</option>)}
            </select>
          </AdminField>
          <button type="submit" className="primary-button" disabled={action.busy || resource.refreshing}>Сохранить статус</button>
        </form> : <p className="admin-status-final">Статус окончательный.</p>}
        <AdminFeedback action={action} />
      </OrderDetails>}
    </>
  );
}

export function Administration({ user, logout, busy, notice }) {
  const { pathname } = useLocation();
  if (user?.role !== 'admin') {
    return (
      <main className="wrap content">
        <div className="page-heading"><h1>Панель администратора</h1></div>
        {user === undefined ? <p className="notice" role="status">Проверяем доступ…</p> : <div className="notice">
          <p>Панель доступна только администратору.</p>
          {user === null && <Link to="/login" className="primary-button" state={{ returnTo: pathname }}>Войти</Link>}
          {user && <Link to="/" className="text-link">На витрину</Link>}
        </div>}
      </main>
    );
  }
  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <Link to="/admin" className="brand"><strong>Creamly</strong><small>Панель администратора</small></Link>
        <nav aria-label="Разделы админки">
          <NavLink to="/admin/products">Товары</NavLink>
          <NavLink to="/admin/categories">Категории</NavLink>
          <NavLink to="/admin/orders">Заказы</NavLink>
          <NavLink to="/admin/reports">Отчёты</NavLink>
        </nav>
        <div className="admin-sidebar-links"><Link to="/" className="text-link">На витрину</Link>
          <button type="button" className="link-button" disabled={busy} onClick={logout}>Выйти</button></div>
      </aside>
      <main className="admin-main">
        <div className="admin-top">{user.name}</div>
        {notice && <p className="notice" role="alert">{notice}</p>}
        <Routes>
          <Route index element={<Navigate to="products" replace />} />
          <Route path="products" element={<AdminProducts />} />
          <Route path="products/new" element={<AdminProduct key="create" />} />
          <Route path="products/:id" element={<AdminProduct key="edit" />} />
          <Route path="categories" element={<AdminCategories />} />
          <Route path="orders" element={<AdminOrders />} />
          <Route path="orders/:id" element={<AdminOrder />} />
          <Route path="reports" element={<AdminReports />} />
          <Route path="*" element={<p className="notice">Раздел не найден.</p>} />
        </Routes>
      </main>
    </div>
  );
}
