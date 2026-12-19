import assert from 'node:assert/strict';
import test from 'node:test';
import { imageUrl, isId } from '../server/src/catalog.js';

const identifiers = [
  ['U03-01. Нижняя граница положительного bigint', '1', true],
  ['U03-02. Верхняя граница PostgreSQL bigint', '9223372036854775807', true],
  ['U03-03. Следующее число после верхней границы', '9223372036854775808', false],
  ['U03-04. Двадцатизначное число', '10000000000000000000', false],
  ['U03-05. Ноль', '0', false],
  ['U03-06. Отрицательное число', '-1', false],
  ['U03-07. Ведущий ноль', '01', false],
  ['U03-08. Пробелы', ' 1 ', false],
  ['U03-09. Дробное число', '1.5', false],
  ['U03-10. Пустая строка', '', false],
  ['U03-11. Передано число вместо строки', 1, false],
  ['U03-12. Передан массив вместо строки', ['1'], false],
];

for (const [description, input, expected] of identifiers) {
  test(description, () => assert.equal(isId(input), expected));
}

test('U04-01. Для изображения-заглушки возвращается null', () => {
  assert.equal(imageUrl('placeholder.png'), null);
});

test('U04-02. Обычный ключ преобразуется в URL товара', () => {
  assert.equal(imageUrl('vanilla.png'), '/media/products/vanilla.png');
});

test('U04-03. Пробел, кириллица и # кодируются в URL', () => {
  assert.equal(imageUrl('С #.png'), '/media/products/%D0%A1%20%23.png');
});
