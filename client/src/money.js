const wholeRubles = new Intl.NumberFormat('ru-RU');

export function amount(price, quantity = 1) {
  const [whole, fraction = ''] = String(price).split('.');
  return (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))) * BigInt(quantity);
}

export function money(cents) {
  const fraction = cents % 100n;
  return wholeRubles.format(cents / 100n) + (fraction ? ',' + String(fraction).padStart(2, '0') : '') + ' ₽';
}
