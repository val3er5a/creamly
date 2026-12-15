import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api, useData, writeApi } from './api.js';

const BasketContext = createContext(null);
const storageKey = 'creamly.cart';
const emptyGuest = { items: [], transfer: null };
let guestInMemory = null;

function readGuest() {
  if (guestInMemory) return guestInMemory;
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey));
    if (!Array.isArray(raw?.items)) return emptyGuest;
    return {
      items: raw.items.filter((item) => typeof item?.variantId === 'string' && /^[1-9]\d{0,18}$/.test(item.variantId)
        && Number.isInteger(item.quantity) && item.quantity > 0 && item.quantity <= 99).slice(0, 100),
      transfer: raw.transfer ?? null,
    };
  } catch {
    return null;
  }
}

export function BasketProvider({ user, children }) {
  const [guest, setGuest] = useState(() => readGuest() ?? emptyGuest);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [mergeError, setMergeError] = useState(null);
  const inFlight = useRef(false);
  const autoMerge = useRef(false);
  const buyer = user?.role === 'buyer';
  const local = user === null;

  const params = new URLSearchParams(guest.items.map(({ variantId }) => ['variant', variantId]));
  const quote = useData(local && guest.items.length ? '/cart/preview?' + params : null);
  const serverCart = useData(buyer ? '/cart' : null, true);
  const favorites = useData(buyer ? '/favorites' : null, true);
  const quoted = new Map(quote.data?.items.map((item) => [item.variantId, item]));
  const items = local ? guest.items.map((line) => ({
    ...quoted.get(line.variantId), ...line, available: quoted.has(line.variantId),
  })) : serverCart.data?.items ?? [];
  const resource = local ? quote : serverCart;

  useEffect(() => {
    function sync(event) {
      if (event.key === storageKey || event.key === null) {
        const current = readGuest();
        if (current) setGuest(current);
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function currentGuest() {
    return readGuest() ?? guest;
  }

  function saveGuest(value) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(value));
      guestInMemory = null;
    } catch {
      guestInMemory = value;
    }
    setGuest(value);
  }

  async function run(action, success, onError) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const message = await action();
      if (message || success) setNotice({ message: message || success });
    } catch (error) {
      setNotice({ message: error.message, error: true });
      onError?.(error);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function merge(rebase = false) {
    return run(async () => {
      let snapshot = currentGuest();
      if (!snapshot.items.length) return;
      if (snapshot.transfer && snapshot.transfer.buyerId !== user.id) {
        throw new Error('Войдите в аккаунт, в котором начался перенос корзины.');
      }
      if (rebase || !snapshot.transfer) {
        const { items: current } = await api('/cart');
        snapshot = currentGuest();
        if (!snapshot.items.length) return;
        if (snapshot.transfer && snapshot.transfer.buyerId !== user.id) {
          throw new Error('Войдите в аккаунт, в котором начался перенос корзины.');
        }
        if (rebase || !snapshot.transfer) {
          const counts = new Map(current.map((item) => [item.variantId, item.quantity]));
          snapshot = {
            ...snapshot,
            transfer: { buyerId: user.id, items: snapshot.items.map((item) => ({
              ...item, before: counts.get(item.variantId) ?? 0,
            })) },
          };
          saveGuest(snapshot);
        }
      }

      const { skipped, capped } = await writeApi('/cart/merge', 'POST', { items: snapshot.transfer.items });
      const latest = currentGuest();
      const transferred = new Map(snapshot.transfer.items.map((item) => [item.variantId, item.quantity]));
      // Another tab may already have cleared this batch after a successful response.
      if (JSON.stringify(latest.transfer) === JSON.stringify(snapshot.transfer)) {
        saveGuest({
          transfer: null,
          items: latest.items.map((item) => ({ ...item, quantity: item.quantity - (transferred.get(item.variantId) ?? 0) }))
            .filter((item) => item.quantity > 0),
        });
      } else {
        setGuest(latest);
      }
      setMergeError(null);
      serverCart.retry();
      return [
        'Гостевая корзина объединена с корзиной аккаунта.',
        skipped ? 'Недоступных фасовок пропущено: ' + skipped + '.' : '',
        capped ? 'Количество ограничено до 99 для позиций: ' + capped + '.' : '',
      ].filter(Boolean).join(' ');
    }, null, (error) => {
      setMergeError(error);
      serverCart.retry();
    });
  }

  useEffect(() => {
    if (!buyer || !serverCart.data || !guest.items.length || autoMerge.current) return;
    autoMerge.current = true;
    void merge();
  }, [buyer, serverCart.data, guest.items.length]);

  const transferring = buyer && guest.items.length > 0 && !mergeError;
  const canEdit = !busy && (local ? !guest.transfer : buyer && Boolean(serverCart.data) && !serverCart.refreshing && !transferring);

  function changeCart(variantId, quantity, before) {
    if (!canEdit) return;
    const message = quantity === 0 ? 'Позиция удалена из корзины.' : 'Корзина обновлена.';
    return run(async () => {
      if (quantity > 99) throw new Error('Можно добавить не более 99 единиц одной фасовки.');
      if (local) {
        const snapshot = currentGuest();
        const existing = snapshot.items.find((item) => item.variantId === variantId);
        if ((existing?.quantity ?? 0) !== before || snapshot.transfer) {
          setGuest(snapshot);
          throw new Error('Корзина изменилась в другой вкладке. Повторите действие.');
        }
        if (!existing && quantity && snapshot.items.length >= 100) {
          throw new Error('В корзине может быть до 100 разных фасовок.');
        }
        const next = quantity === 0 ? snapshot.items.filter((item) => item.variantId !== variantId)
          : existing ? snapshot.items.map((item) => item === existing ? { variantId, quantity } : item)
            : [...snapshot.items, { variantId, quantity }];
        saveGuest({ ...snapshot, items: next });
        if (guestInMemory) return 'Корзина обновлена. Браузер заблокировал сохранение между перезагрузками.';
      } else {
        await writeApi('/cart/items/' + variantId, 'PUT', { quantity, before });
        serverCart.retry();
      }
    }, message, () => {
      if (buyer) serverCart.retry();
    });
  }

  function add(variantId) {
    const before = items.find((item) => item.variantId === variantId)?.quantity ?? 0;
    return changeCart(variantId, before + 1, before);
  }

  function toggleFavorite(id) {
    if (!buyer || !favorites.data || favorites.refreshing) return;
    const selected = !favorites.data.products.some((item) => item.id === id);
    return run(async () => {
      await writeApi('/favorites/' + id, 'PUT', { selected });
      favorites.retry();
    }, selected ? 'Товар добавлен в избранное.' : 'Товар удалён из избранного.');
  }

  const cart = { items, resource, canEdit, add, changeCart, transferring, mergeError, merge,
    refresh: serverCart.retry, guestLocked: local && Boolean(guest.transfer) };
  const value = { cart, buyer, local, user, busy, notice, favorites, toggleFavorite };
  return <BasketContext.Provider value={value}>{children}</BasketContext.Provider>;
}

export function useBasket() {
  return useContext(BasketContext);
}
