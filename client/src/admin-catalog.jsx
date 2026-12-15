import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useData, writeApi } from './api.js';
import { LoadState, portionLabel, priceLabel, ProductImage } from './shop.jsx';
import { AdminFeedback, AdminField, useAdminAction } from './admin-ui.jsx';

export function AdminProducts() {
  const products = useData('/admin/products', true);
  const action = useAdminAction();
  const [search, setSearch] = useState('');
  const listed = products.data?.products.filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()));

  function visibility(product) {
    void action.run(async () => {
      await writeApi('/admin/products/' + product.id + '/visibility', 'PATCH', { active: !product.active });
      products.retry();
    }, product.active ? 'Товар скрыт.' : 'Товар снова открыт для каталога.');
  }

  return (
    <>
      <div className="admin-heading"><h1>Товары</h1><Link className="primary-button" to="/admin/products/new">+ Добавить товар</Link></div>
      <input className="admin-search" type="search" aria-label="Поиск по названию" placeholder="Поиск по названию"
        value={search} onChange={(event) => setSearch(event.target.value)} />
      <AdminFeedback action={action} />
      <LoadState resource={products} loading="Загружаем товары…" />
      {listed?.length === 0 && <p className="notice">Товары не найдены.</p>}
      {listed?.length > 0 && <ul className="admin-list">
        {listed.map((product) => <li className="admin-record" key={product.id}>
          <div className="admin-thumb"><ProductImage product={product} /></div>
          <div className="admin-record-main"><strong>{product.name}</strong><small>{product.category} · Фасовок: {product.variantCount}</small></div>
          {product.price && <strong>от {priceLabel(product.price)}</strong>}
          <span className="admin-tag">{product.active ? 'Активен' : 'Скрыт'}</span>
          <div className="admin-actions">
            <Link className="text-link" to={'/admin/products/' + product.id}>Редактировать</Link>
            <button type="button" className="link-button" disabled={action.busy || products.refreshing}
              onClick={() => visibility(product)}>{product.active ? 'Скрыть' : 'Показать'}</button>
          </div>
        </li>)}
      </ul>}
    </>
  );
}

const characteristics = [
  ['isNatural', 'Натуральные ингредиенты'],
  ['noPreservatives', 'Без консервантов'],
  ['isVegetarian', 'Вегетарианский'],
  ['isNew', 'Новинка'],
];

function ProductForm({ product, categories, refresh }) {
  const action = useAdminAction();
  const navigate = useNavigate();
  const fields = action.error?.fields ?? {};

  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const payload = Object.fromEntries(['name', 'categoryId', 'description', 'flavor', 'ingredients'].map((key) => [key, data.get(key)]));
    for (const [key] of characteristics) payload[key] = data.has(key);
    const request = new FormData();
    request.set('product', JSON.stringify(payload));
    if (form.elements.image.files.length) request.set('image', form.elements.image.files[0]);
    void action.run(async () => {
      if (product) {
        await writeApi('/admin/products/' + product.id, 'PUT', request);
        form.elements.image.value = '';
        refresh();
      } else {
        const { id } = await writeApi('/admin/products', 'POST', request);
        navigate('/admin/products/' + id, { replace: true });
      }
    }, 'Товар сохранён.');
  }

  return (
    <form className="purchase-panel admin-form" onSubmit={submit}>
      <h2>Карточка товара</h2>
      <div className="admin-fields">
        <AdminField label="Название" error={fields.name}>
          <input name="name" required maxLength={150} defaultValue={product?.name} />
        </AdminField>
        <AdminField label="Категория" error={fields.categoryId}>
          <select name="categoryId" aria-label="Категория" required defaultValue={product?.categoryId ?? ''}>
            <option value="" disabled>Выберите категорию</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </AdminField>
        <AdminField label="Вкус" error={fields.flavor}>
          <input name="flavor" required maxLength={100} defaultValue={product?.flavor} />
        </AdminField>
        <AdminField label="Фото товара" error={fields.image}>
          <input name="image" type="file" accept="image/jpeg,image/png,image/webp" />
          <small>JPEG, PNG или WebP, до 4 МБ</small>
        </AdminField>
        <AdminField label="Описание" error={fields.description}>
          <textarea name="description" rows={3} required maxLength={2000} defaultValue={product?.description} />
        </AdminField>
        <AdminField label="Состав" error={fields.ingredients}>
          <textarea name="ingredients" rows={3} required maxLength={2000} defaultValue={product?.ingredients} />
        </AdminField>
      </div>
      {product?.imageUrl && <div className="admin-thumb admin-current-photo"><ProductImage product={product} /></div>}
      <fieldset className="admin-flags">
        <legend>Характеристики</legend>
        {characteristics.map(([key, label]) => <label key={key} className="check-label">
          <input type="checkbox" name={key} defaultChecked={product?.[key] ?? false} />{label}
        </label>)}
      </fieldset>
      <AdminFeedback action={action} />
      <button type="submit" className="primary-button" disabled={action.busy || !categories.length}>Сохранить товар</button>
    </form>
  );
}

function VariantForm({ productId, variant, refresh }) {
  const action = useAdminAction();
  const fields = action.error?.fields ?? {};
  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const body = { price: data.get('price').trim().replace(',', '.'), available: data.has('available') };
    if (!variant) Object.assign(body, { portion: Number(data.get('portion')), unit: data.get('unit') });
    const url = '/admin/products/' + productId + '/variants' + (variant ? '/' + variant.id : '');
    void action.run(async () => {
      await writeApi(url, variant ? 'PUT' : 'POST', body);
      if (!variant) form.reset();
      refresh();
    }, variant ? 'Фасовка сохранена.' : 'Фасовка добавлена.');
  }
  return (
    <form className="variant-edit" onSubmit={submit}>
      <div className="variant-fields">
        {variant ? <strong>{portionLabel(variant)}</strong> : (
          <>
            <AdminField label="Количество на фасовку" error={fields.portion}><input name="portion" type="number" min="1" max="10000" required /></AdminField>
            <AdminField label="Единица" error={fields.unit}><select name="unit" aria-label="Единица"><option value="g">г</option><option value="ml">мл</option></select></AdminField>
          </>
        )}
        <AdminField label="Цена, ₽" error={fields.price}><input name="price" inputMode="decimal" maxLength={13} required defaultValue={variant?.price} /></AdminField>
        <label className="check-label"><input name="available" type="checkbox" defaultChecked={variant?.available ?? true} />Доступна</label>
        <button type="submit" className="secondary-button" disabled={action.busy}>{variant ? 'Сохранить фасовку' : 'Добавить фасовку'}</button>
      </div>
      <AdminFeedback action={action} />
    </form>
  );
}

function ProductEditor({ id }) {
  const categories = useData('/categories');
  const detail = useData(id ? '/admin/products/' + id : null, true);
  const data = detail.data;
  return (
    <>
      <Link to="/admin/products" className="text-link">← Товары</Link>
      <div className="admin-heading"><h1>{id ? 'Редактирование товара' : 'Новый товар'}</h1></div>
      <LoadState resource={categories} loading="Загружаем категории…" />
      <LoadState resource={detail} loading="Загружаем товар…" missing="Товар не найден." />
      {categories.data?.categories.length === 0 && <p className="notice">Сначала <Link to="/admin/categories" className="text-link">добавьте категорию</Link>.</p>}
      {categories.data && (!id || data) && <ProductForm product={data?.product} categories={categories.data.categories} refresh={detail.retry} />}
      {data && <section className="purchase-panel admin-variants">
        <h2>Фасовки</h2>
        {data.variants.length === 0 && <p className="notice">Добавьте доступную фасовку, чтобы активный товар появился в каталоге.</p>}
        {data.variants.map((variant) => <VariantForm key={variant.id} productId={id} variant={variant} refresh={detail.retry} />)}
        <h3>Новая фасовка</h3>
        <VariantForm productId={id} refresh={detail.retry} />
      </section>}
    </>
  );
}

export function AdminProduct() {
  const { id } = useParams();
  return <ProductEditor key={id ?? 'new'} id={id} />;
}

export function AdminCategories() {
  const categories = useData('/categories', true);
  const action = useAdminAction();
  const [editing, setEditing] = useState(null);
  const fields = action.error?.fields ?? {};
  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    void action.run(async () => {
      await writeApi('/admin/categories' + (editing ? '/' + editing.id : ''), editing ? 'PUT' : 'POST', body);
      form.reset();
      setEditing(null);
      categories.retry();
    }, 'Категория сохранена.');
  }
  function remove(category) {
    if (!window.confirm('Удалить категорию «' + category.name + '»?')) return;
    void action.run(async () => {
      await writeApi('/admin/categories/' + category.id, 'DELETE');
      if (editing?.id === category.id) setEditing(null);
      categories.retry();
    }, 'Категория удалена.');
  }
  return (
    <>
      <div className="admin-heading"><h1>Категории</h1></div>
      <form className="purchase-panel admin-form" key={editing?.id ?? 'new'} onSubmit={submit}>
        <h2>{editing ? 'Редактирование категории' : 'Новая категория'}</h2>
        <div className="admin-fields">
          <AdminField label="Название категории" error={fields.name}><input name="name" maxLength={100} required defaultValue={editing?.name} /></AdminField>
          <AdminField label="Описание категории" error={fields.description}><textarea name="description" maxLength={2000} rows={2} defaultValue={editing?.description} /></AdminField>
        </div>
        <div className="admin-actions">
          <button type="submit" className="primary-button" disabled={action.busy}>{editing ? 'Сохранить категорию' : 'Добавить категорию'}</button>
          {editing && <button type="button" className="link-button" disabled={action.busy} onClick={() => setEditing(null)}>Отмена</button>}
        </div>
        <AdminFeedback action={action} />
      </form>
      <LoadState resource={categories} loading="Загружаем категории…" />
      {categories.data?.categories.length === 0 && <p className="notice">Категорий пока нет.</p>}
      {categories.data?.categories.length > 0 && (
        <ul className="admin-list">
          {categories.data.categories.map((category) => <li className="admin-record" key={category.id}>
            <div className="admin-record-main"><strong>{category.name}</strong>{category.description && <small>{category.description}</small>}</div>
            <div className="admin-actions">
              <button type="button" className="link-button" disabled={action.busy} onClick={() => setEditing(category)}>Редактировать</button>
              <button type="button" className="link-button" disabled={action.busy} onClick={() => remove(category)}>Удалить</button>
            </div>
          </li>)}
        </ul>
      )}
    </>
  );
}
