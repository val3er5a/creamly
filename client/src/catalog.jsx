import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { useData } from './api.js';
import { useBasket } from './basket-state.jsx';
import { catalogLink, FavoriteButton, LoadState, portionLabel, priceLabel, ProductCard, ProductImage, Search } from './shop.jsx';

const cone = '/creamly-cone.webp';

function categoryLink(categories, name) {
  const category = categories.find((item) => item.name === name);
  return category ? catalogLink({ category: category.id }) : '/catalog';
}

export function Home() {
  const popular = useData('/products?hits=1');
  const { data } = useData('/categories');
  const categories = data?.categories ?? [];

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <h1>Лето в каждом<br />шарике</h1>
          <p className="hero-desktop-copy">Больше чем просто мороженое.<br className="desktop-break" /> Натуральные ингредиенты, любимые вкусы и яркие эмоции в каждом шарике.</p>
          <p className="hero-mobile-copy">Попробуй новые ягодные вкусы</p>
          <Link className="primary-button hero-link" to="/catalog">Смотреть каталог <span aria-hidden="true">→</span></Link>
        </div>
        <div className="hero-art"><img src={cone} alt="Рожок с тремя шариками мороженого" fetchPriority="high" /></div>
      </section>

      <nav className="mobile-categories" aria-label="Подборки">
        <Link to={categoryLink(categories, 'Классика')}><span aria-hidden="true">♧</span>Классика</Link>
        <Link to={catalogLink({ natural: '1' })}><span aria-hidden="true">❧</span>Натуральное</Link>
        <Link to={catalogLink({ new: '1' })}><span aria-hidden="true">♡</span>Новинки</Link>
        <Link to={catalogLink({ hits: '1' })}><span aria-hidden="true">☆</span>Хиты</Link>
      </nav>

      <section aria-labelledby="popular-heading" className="home-popular">
        <div className="section-heading">
          <h2 id="popular-heading">Популярное</h2>
          <Link className="text-link" to="/catalog">Весь каталог <span aria-hidden="true">→</span></Link>
        </div>
        <div className="popular-layout">
          <div className="popular-grid">
            <LoadState resource={popular} loading="Загружаем популярные товары…" />
            {popular.data?.products.slice(0, 2).map((product) => <ProductCard key={product.id} product={product} />)}
            {popular.data?.products.length === 0 && <p className="notice">Популярные товары появятся после первых заказов.</p>}
          </div>
          <aside className="flavor-panel">
            <h2>Найди свой вкус</h2>
            <p>Классическое мороженое и лёгкие фруктовые сорбеты — выбирай по настроению.</p>
            <div className="flavor-links">
              <Link to={categoryLink(categories, 'Классика')}>Классика</Link>
              <Link to={categoryLink(categories, 'Сорбеты')}>Сорбеты</Link>
              <Link to={catalogLink({ new: '1' })}>Новинки</Link>
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}

const flags = [['new', 'Новинки'], ['natural', 'Натуральное'], ['hits', 'Хиты']];

function Filters({ categories, params, update, resource }) {
  const [expanded, setExpanded] = useState(false);
  const selected = params.getAll('category');

  function apply(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = new URLSearchParams(params);
    for (const key of ['category', 'minPrice', 'maxPrice', ...flags.map(([name]) => name)]) {
      next.delete(key);
      form.getAll(key).filter(Boolean).forEach((value) => next.append(key, value.trim()));
    }
    setExpanded(false);
    update(next);
  }

  function reset(event) {
    event.currentTarget.form.reset();
    setExpanded(false);
    update(new URLSearchParams());
  }

  return (
    <aside className="filter-panel" data-expanded={expanded}>
      <h2 className="filter-heading">Фильтры</h2>
      <button type="button" className="filter-toggle" aria-expanded={expanded} aria-controls="catalog-filters"
        onClick={() => setExpanded(!expanded)}>Фильтры <span aria-hidden="true">{expanded ? '−' : '+'}</span></button>
      <form id="catalog-filters" onSubmit={apply} key={params.toString()}>
        <fieldset>
          <legend>Категории</legend>
          {selected.length === 0 && <p className="filter-all">Все товары</p>}
          <LoadState resource={resource} loading="Загружаем категории…" />
          {categories.map((category) => (
            <label className="check-label" key={category.id}>
              <input type="checkbox" name="category" value={category.id} defaultChecked={selected.includes(category.id)} />
              {category.name}
            </label>
          ))}
          {flags.map(([name, label]) => (
            <label className="check-label" key={name}>
              <input type="checkbox" name={name} value="1" defaultChecked={params.get(name) === '1'} />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset className="price-filter">
          <legend>Цена, ₽</legend>
          <div>
            <input type="number" min="0" step="0.01" name="minPrice" aria-label="Минимальная цена" placeholder="От 0"
              defaultValue={params.get('minPrice') ?? ''} />
            <input type="number" min="0" step="0.01" name="maxPrice" aria-label="Максимальная цена" placeholder="До"
              defaultValue={params.get('maxPrice') ?? ''} />
          </div>
        </fieldset>
        <div className="filter-actions">
          <button type="submit" className="primary-button">Применить</button>
          <button type="button" className="link-button" onClick={reset}>Сбросить фильтры</button>
        </div>
      </form>
    </aside>
  );
}

export function Catalog() {
  const [params, setParams] = useSearchParams();
  const categories = useData('/categories');
  const products = useData('/products?' + params);

  function update(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  }

  return (
    <>
      <div className="page-heading">
        <h1>Каталог мороженого</h1>
        <p>Выберите любимый вкус</p>
      </div>
      <div className="catalog-layout">
        <Filters categories={categories.data?.categories ?? []} resource={categories} params={params} update={setParams} />
        <section aria-label="Товары" className="catalog-content">
          <div className="catalog-toolbar">
            <Search key={params.get('q')} initialValue={params.get('q') ?? ''} onSearch={(term) => update('q', term)} label="Поиск по каталогу" />
            <div className="sort">
              <select aria-label="Сортировка" value={params.get('sort') ?? 'popular'} onChange={(event) => update('sort', event.target.value)}>
                <option value="popular">Сортировка: по популярности</option>
                <option value="price-asc">Сначала дешевле</option>
                <option value="price-desc">Сначала дороже</option>
              </select>
            </div>
          </div>
          <LoadState resource={products} loading="Загружаем каталог…" />
          {products.error?.fields && Object.values(products.error.fields).length > 0 && (
            <ul className="filter-errors">{Object.values(products.error.fields).map((message) => <li key={message}>{message}</li>)}</ul>
          )}
          {products.data && <p className="catalog-count" role="status">Найдено: {products.data.products.length}</p>}
          {products.data?.products.length === 0 && (
            <div className="notice">
              <p>Товары не найдены. Измените запрос или фильтры.</p>
              <Link className="text-link" to="/catalog">Показать весь каталог</Link>
            </div>
          )}
          {products.data?.products.length > 0 && (
            <div className="catalog-grid">
              {products.data.products.map((product) => <ProductCard key={product.id} product={product} />)}
              <Link to={catalogLink({ new: '1' })} className="catalog-promo">
                <span><img src={cone} alt="" /></span>
                <strong>Лето в каждом шарике</strong>
              </Link>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

export function Product() {
  const { cart } = useBasket();
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const resource = useData('/products/' + encodeURIComponent(id));
  const { product, variants } = resource.data ?? {};
  const chosen = variants?.find((variant) => variant.id === params.get('variant'))
    ?? variants?.reduce((lowest, variant) => Number(variant.price) < Number(lowest.price) ? variant : lowest);

  if (!product) {
    return (
      <div className="detail-state">
        <Link className="text-link" to="/catalog">← Каталог</Link>
        <LoadState resource={resource} loading="Загружаем информацию о товаре…" missing="Товар не найден или недоступен." />
      </div>
    );
  }

  return (
    <>
      <nav className="breadcrumbs" aria-label="Путь к товару">
        <Link to="/">Главная</Link><span aria-hidden="true">/</span>
        <Link to="/catalog">Каталог</Link><span aria-hidden="true">/</span>
        <span aria-current="page">{product.name}</span>
      </nav>
      <article className="detail">
        <div className="detail-frame"><div className="detail-photo"><ProductImage product={product} /></div></div>
        <div className="detail-info">
          <div className="detail-title"><h1>{product.name}</h1><FavoriteButton product={product} /></div>
          <p className="detail-description">{product.description}</p>
          <ul className="product-traits">
            {product.isNatural && <li>Натуральные ингредиенты</li>}
            {product.noPreservatives && <li>Без консервантов</li>}
            {product.isVegetarian && <li>Вегетарианский продукт</li>}
          </ul>
          <dl className="product-facts">
            <div><dt>Категория</dt><dd><Link className="text-link" to={catalogLink({ category: product.categoryId })}>{product.category}</Link></dd></div>
            <div><dt>Вкус</dt><dd>{product.flavor}</dd></div>
            <div><dt>Состав</dt><dd>{product.ingredients}</dd></div>
          </dl>
          <fieldset className="variants">
            <legend>Выберите фасовку</legend>
            <div>
              {variants.map((variant) => (
                <label key={variant.id} className="variant-option">
                  <input type="radio" name="variant" value={variant.id} checked={chosen.id === variant.id}
                    onChange={() => setParams({ variant: variant.id }, { replace: true })} />
                  <span>{portionLabel(variant)} <span aria-hidden="true">·</span> {priceLabel(variant.price)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="detail-price">
            <strong aria-live="polite">{priceLabel(chosen.price)}</strong>
            <button type="button" className="primary-button" disabled={!cart.canEdit} onClick={() => cart.add(chosen.id)}>Добавить в корзину</button>
          </div>
        </div>
      </article>
    </>
  );
}
