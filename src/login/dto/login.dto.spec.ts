import { validateSync } from 'class-validator';
import { PasswordlessCodeDto } from './login.dto.js';

describe('PasswordlessCodeDto', () => {
  it('accepts whitespace pasted with a code and rejects letters', () => {
    expect(
      validateSync(
        Object.assign(new PasswordlessCodeDto(), { code: '123 456' }),
      ),
    ).toEqual([]);
    expect(
      validateSync(
        Object.assign(new PasswordlessCodeDto(), { code: '123s456' }),
      ),
    ).not.toEqual([]);
  });
});
