import { expect, it } from 'vitest';
import { groupIntegerDigits } from './number-format';

it('整数部だけに桁区切りを入れ、小数と指数はそのままにする',()=>{
  expect(groupIntegerDigits(1234567.123456)).toBe('1,234,567.123456');
  expect(groupIntegerDigits(0.000123)).toBe('0.000123');
  expect(groupIntegerDigits(-1234.5678)).toBe('-1,234.5678');
  expect(groupIntegerDigits(1.23e-20)).toBe('1.23e-20');
  expect(groupIntegerDigits(1e+21)).toBe('1e+21');
});
