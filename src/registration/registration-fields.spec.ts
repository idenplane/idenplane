import { BadRequestException, Logger } from '@nestjs/common';
import {
  fieldView,
  publicField,
  registrationValues,
} from './registration-fields.js';
const definition = {
  realmId: 'r',
  name: 'contact',
  displayName: 'Contact',
  type: 'text',
  options: ['red', 'green'],
  sortOrder: 0,
  required: true,
};
describe('custom registration values', () => {
  it.each([
    ['email', 'no-address'],
    ['number', 'Infinity'],
    ['checkbox', 'false'],
    ['select', 'blue'],
    ['multi-select', ['green', 5]],
    ['text', ['one', 'two']],
    ['text', '<b>'],
  ])('checks %s on the server', (type, raw) => {
    expect(() =>
      registrationValues([{ ...definition, type: String(type) }], {
        contact: raw,
      }),
    ).toThrow();
  });
  it('handles a single or repeated multi-select and retains selected state', () => {
    const field = { ...definition, type: 'multi-select' };
    expect(
      registrationValues([field], { attr_contact: ['red', 'green'] }, true)
        .custom,
    ).toEqual({ contact: 'red,green' });
    expect(
      registrationValues([field], { attr_contact: 'green' }, true).custom,
    ).toEqual({ contact: 'green' });
    expect(fieldView(field, ['red']).multiOptions).toEqual([
      { value: 'red', selected: true },
      { value: 'green', selected: false },
    ]);
  });
  it('never echoes or stores a password, and does not re-check an unchecked default', async () => {
    const field = { ...definition, type: 'password' };
    expect(fieldView(field, 'private').value).toBe('');
    const values = registrationValues([field], { contact: 'private' });
    expect(values.custom).toEqual({});
    expect(await values.userData({} as never)).toEqual({});
    expect(() =>
      registrationValues(
        [{ ...definition, type: 'checkbox', defaultValue: 'true' }],
        {},
        true,
      ),
    ).toThrow('required');
  });
  it('matches the entire value like HTML pattern and requires explicit checkbox acceptance', () => {
    const field = { ...definition, validationPattern: '[0-9]{2}' };
    expect(() =>
      registrationValues([field], { attr_contact: 'A12' }, true),
    ).toThrow('Contact');
    expect(registrationValues([field], { contact: '12' }).custom).toEqual({
      contact: '12',
    });
    expect(() =>
      registrationValues(
        [{ ...definition, type: 'checkbox', defaultValue: 'true' }],
        {},
      ),
    ).toThrow(BadRequestException);
  });

  it.each(['[', '(a+)+$'])(
    'omits an unusable stored pattern %s from both the input and validation',
    (validationPattern) => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      const field = {
        ...definition,
        id: 'pattern-' + validationPattern,
        validationPattern,
      };
      expect(fieldView(field, '').validationPattern).toBeNull();
      expect(registrationValues([field], { contact: 'valid' }).custom).toEqual({
        contact: 'valid',
      });
      expect(() => registrationValues([field], {}, true)).toThrow('Contact');
      expect(() =>
        registrationValues([field], { attr_contact: '<b>' }, true),
      ).toThrow('Contact');
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/validationPattern.*"r".*"contact"/),
      );
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    },
  );

  it('keeps valid patterns and their subject limit, even for an empty legacy select', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const field = {
      ...definition,
      type: 'select',
      options: [],
      validationPattern: '[a-z]+',
    };
    expect(fieldView(field, '')).toMatchObject({
      type: 'text',
      required: true,
    });
    expect(
      registrationValues([field], { attr_contact: 'red' }, true).custom,
    ).toEqual({ contact: 'red' });
    for (const contact of ['', '123', 'a'.repeat(2049)])
      expect(() => registrationValues([field], { contact })).toThrow(
        BadRequestException,
      );
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/select.*"r".*"contact"/),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('skips a bad stored default on both paths, logs once per definition and still checks input', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const field = {
      ...definition,
      id: 'number',
      type: 'number',
      defaultValue: 'abc',
      required: false,
    };
    expect(publicField(field).defaultValue).toBeNull();
    expect(fieldView(field).value).toBe('');
    expect(registrationValues([field], {}).custom).toEqual({});
    expect(registrationValues([field], {}, true).custom).toEqual({});
    expect(() => registrationValues([field], { contact: 'abc' })).toThrow(
      BadRequestException,
    );
    expect(() =>
      registrationValues([{ ...field, required: true }], {}),
    ).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          message: ["attributes.contact: 'Contact' is required."],
        }),
      }),
    );
    expect(registrationValues([field], { contact: '42' }).custom).toEqual({
      contact: '42',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/defaultValue.*"r".*"contact"/),
    );
    expect(warn.mock.calls[0][0]).not.toContain('abc');
    fieldView({ ...field, id: 'other' });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(field.defaultValue).toBe('abc');
    warn.mockRestore();
  });
});
