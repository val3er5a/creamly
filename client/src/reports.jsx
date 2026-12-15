import { useSearchParams } from 'react-router';
import { useData } from './api.js';
import { amount, money } from './money.js';
import { LoadState } from './shop.jsx';

const integers = new Intl.NumberFormat('ru-RU');
const dates = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeZone: 'UTC' });
const displayDate = (date) => dates.format(new Date(date + 'T00:00:00Z'));
const integer = (value) => integers.format(BigInt(value));

function ReportTable({ label, headings, rows }) {
  return rows.length ? (
    <div className="report-scroll">
      <table className="report-table" aria-label={label}>
        <thead><tr>{headings.map((heading) => <th key={heading} scope="col">{heading}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row[0]}>{row.map((cell, index) => <td key={index}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  ) : <p className="order-empty">За этот период данных нет.</p>;
}

export function AdminReports() {
  const [params, setParams] = useSearchParams();
  const resource = useData('/admin/reports?' + params);
  const data = resource.data;
  const from = params.get('from') ?? data?.period.from ?? '';
  const to = params.get('to') ?? data?.period.to ?? '';
  const total = data?.daily.reduce((sum, day) => ({
    orders: sum.orders + BigInt(day.orders),
    cancelled: sum.cancelled + BigInt(day.cancelled),
    value: sum.value + amount(day.value),
    completed: sum.completed + amount(day.completed),
  }), { orders: 0n, cancelled: 0n, value: 0n, completed: 0n });

  function apply(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setParams({ from: form.get('from'), to: form.get('to') });
  }

  return (
    <>
      <div className="admin-heading"><h1>Отчёты</h1></div>
      <form className="report-filter" key={from + ':' + to} onSubmit={apply}>
        <label className="admin-field">С даты<input name="from" type="date" defaultValue={from} required /></label>
        <label className="admin-field">По дату<input name="to" type="date" defaultValue={to} required /></label>
        <button type="submit" className="primary-button">Показать</button>
        <button type="button" className="link-button" onClick={(event) => {
          event.currentTarget.form.reset();
          setParams({});
        }}>Последние 30 дней</button>
        {data && <a className="secondary-button" href={'/api/admin/reports/daily.csv?' + new URLSearchParams(data.period)} download>Скачать CSV</a>}
      </form>
      <LoadState resource={resource} loading="Загружаем отчёты…" />
      {data && <>
        <dl className="report-totals">
          <div><dt>Заказов</dt><dd>{integer(total.orders)}</dd></div>
          <div><dt>Отменено</dt><dd>{integer(total.cancelled)}</dd></div>
          <div><dt>Стоимость заказов</dt><dd>{money(total.value)}</dd></div>
          <div><dt>Стоимость выполненных</dt><dd>{money(total.completed)}</dd></div>
        </dl>
        <section className="purchase-panel report-section">
          <h2>Заказы по дням</h2>
          <ReportTable label="Заказы по дням" headings={['Дата', 'Заказов', 'Отменено', 'Стоимость', 'Выполнено, ₽']}
            rows={data.daily.map((day) => [displayDate(day.date), integer(day.orders), integer(day.cancelled), money(amount(day.value)), money(amount(day.completed))])} />
        </section>
        <section className="purchase-panel report-section">
          <h2>Заказы по категориям</h2>
          <ReportTable label="Заказы по категориям" headings={['Категория', 'Заказов', 'Единиц', 'Стоимость']}
            rows={data.categories.map((row) => [row.name, integer(row.orders), integer(row.units), money(amount(row.value))])} />
        </section>
        <section className="purchase-panel report-section">
          <h2>Топ-5 товаров за прошлый месяц</h2>
          <ReportTable label="Топ товаров" headings={['Товар', 'Единиц', 'Стоимость']}
            rows={data.top.map((row, i) => [(i + 1) + '. ' + row.name, integer(row.units), money(amount(row.value))])} />
        </section>
      </>}
    </>
  );
}
