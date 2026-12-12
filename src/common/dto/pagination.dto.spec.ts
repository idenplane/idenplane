import {
  BadRequestException,
  type ExecutionContext,
  type NestInterceptor,
  ValidationPipe,
} from '@nestjs/common';
import {
  INTERCEPTORS_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { firstValueFrom, of } from 'rxjs';
import {
  ApiOptionalPagination,
  ApiPagination,
  MAX_FIRST,
  PaginateList,
  Pagination,
  PaginationQuery,
  REMOVED_PAGINATION_NAMES,
  resolveOptionalPagination,
  resolvePagination,
  type PageRequest,
  type PaginationOptions,
} from './pagination.dto.js';

const plain: PaginationOptions = { defaultMax: 50, maxCap: 200 };

function errorsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse()['message'] as string[];
  }
  throw new Error('expected a BadRequestException');
}

describe('resolvePagination', () => {
  it('defaults to first=0 and the endpoint default max', () => {
    expect(resolvePagination({}, plain)).toEqual({ first: 0, max: 50 });
    expect(resolvePagination(undefined, plain)).toEqual({ first: 0, max: 50 });
  });

  it('reads first and max', () => {
    expect(resolvePagination({ first: '10', max: '25' }, plain)).toEqual({
      first: 10,
      max: 25,
    });
  });

  it('accepts the boundaries: first=0, max=1 and max=cap', () => {
    expect(resolvePagination({ first: '0', max: '1' }, plain)).toEqual({
      first: 0,
      max: 1,
    });
    expect(resolvePagination({ max: '200' }, plain).max).toBe(200);
    expect(resolvePagination({ first: String(MAX_FIRST) }, plain).first).toBe(
      MAX_FIRST,
    );
  });

  it('treats an empty value as absent', () => {
    expect(resolvePagination({ first: '', max: '' }, plain)).toEqual({
      first: 0,
      max: 50,
    });
  });

  it('refuses max over the cap', () => {
    expect(errorsOf(() => resolvePagination({ max: '201' }, plain))).toEqual([
      'max must not be greater than 200',
    ]);
  });

  it('refuses first past the integer range', () => {
    expect(
      errorsOf(() =>
        resolvePagination({ first: String(MAX_FIRST + 1) }, plain),
      ),
    ).toEqual([`first must not be greater than ${MAX_FIRST}`]);
  });

  it.each([
    ['-1', 'first must be an integer'],
    ['1.5', 'first must be an integer'],
    ['abc', 'first must be an integer'],
    [' 1', 'first must be an integer'],
    ['1e3', 'first must be an integer'],
    ['99999999999999999', 'first must be an integer'],
  ])('refuses first=%j', (value, message) => {
    expect(errorsOf(() => resolvePagination({ first: value }, plain))).toEqual([
      message,
    ]);
  });

  it('refuses max=0 and a negative max', () => {
    expect(errorsOf(() => resolvePagination({ max: '0' }, plain))).toEqual([
      'max must not be less than 1',
    ]);
    expect(errorsOf(() => resolvePagination({ max: '-5' }, plain))).toEqual([
      'max must be an integer',
    ]);
  });

  it('refuses a repeated parameter', () => {
    expect(
      errorsOf(() => resolvePagination({ max: ['10', '20'] }, plain)),
    ).toEqual(['max must be an integer']);
  });

  it('lists every bad value at once', () => {
    expect(
      errorsOf(() => resolvePagination({ first: 'x', max: '0' }, plain)),
    ).toEqual(['first must be an integer', 'max must not be less than 1']);
  });

  it.each(REMOVED_PAGINATION_NAMES.map((name) => [name]))(
    'refuses the removed name %s',
    (name) => {
      expect(errorsOf(() => resolvePagination({ [name]: '2' }, plain))).toEqual(
        [`${name} is not supported: use first and max`],
      );
    },
  );

  it('refuses a removed name even next to first/max or empty', () => {
    expect(
      errorsOf(() =>
        resolvePagination({ first: '0', max: '10', page: '' }, plain),
      ),
    ).toEqual(['page is not supported: use first and max']);
  });

  it('lists every removed name and bad value at once', () => {
    expect(
      errorsOf(() =>
        resolvePagination({ page: '3', limit: '10', max: '0' }, plain),
      ),
    ).toEqual([
      'page is not supported: use first and max',
      'limit is not supported: use first and max',
      'max must not be less than 1',
    ]);
  });

  it('leaves the other query parameters alone', () => {
    expect(
      resolvePagination({ search: 'x', type: 'LOGIN', max: '5' }, plain),
    ).toEqual({ first: 0, max: 5 });
  });
});

describe('resolveOptionalPagination', () => {
  it('opts out when both paging values are absent or empty', () => {
    expect(resolveOptionalPagination(undefined)).toBeUndefined();
    expect(resolveOptionalPagination({ first: '', max: '' })).toBeUndefined();
    expect(
      resolveOptionalPagination({ limit: '2', search: 'x' }),
    ).toBeUndefined();
  });

  it('defaults the other paging value when only one is sent', () => {
    expect(resolveOptionalPagination({ first: '5' })).toEqual({
      first: 5,
      max: 100,
    });
    expect(resolveOptionalPagination({ max: '1000' })).toEqual({
      first: 0,
      max: 1000,
    });
  });

  it('uses the shared validation once pagination is requested', () => {
    expect(
      errorsOf(() =>
        resolveOptionalPagination({
          limit: '2',
          first: ['1', '2'],
          max: '1001',
        }),
      ),
    ).toEqual([
      'limit is not supported: use first and max',
      'first must be an integer',
      'max must not be greater than 1000',
    ]);
  });
});

describe('@PaginateList', () => {
  class Probe {
    @PaginateList('items')
    list() {}
  }

  const [interceptor] = Reflect.getMetadata(
    INTERCEPTORS_METADATA,
    Probe.prototype.list,
  ) as NestInterceptor[];
  const ctx = (query: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ query }) }),
    }) as ExecutionContext;

  it('slices the collection and retains the envelope metadata', async () => {
    const result = { items: ['one', 'two', 'three'], total: 3 };
    const handler = { handle: () => of(result) };
    const paged = await interceptor.intercept(
      ctx({ first: '1', max: '1' }),
      handler,
    );
    await expect(firstValueFrom(paged)).resolves.toEqual({
      items: ['two'],
      total: 3,
    });
    const full = await interceptor.intercept(ctx({}), handler);
    await expect(firstValueFrom(full)).resolves.toBe(result);
  });
});

describe('@Pagination', () => {
  const opts: PaginationOptions = { defaultMax: 20, maxCap: 100 };

  class Probe {
    list(@Pagination(opts) page: PageRequest) {
      return page;
    }
  }

  function factory() {
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      Probe,
      'list',
    ) as Record<
      string,
      { factory: (data: unknown, ctx: unknown) => unknown; data: unknown }
    >;
    return Object.values(args)[0];
  }

  const ctx = (query: Record<string, unknown>) => ({
    switchToHttp: () => ({ getRequest: () => ({ query }) }),
  });

  it('resolves the page from the request query', () => {
    const { factory: fn, data } = factory();
    expect(fn(data, ctx({ first: '10', max: '10', search: 'x' }))).toEqual({
      first: 10,
      max: 10,
    });
  });

  it('answers 400 on a bad value', () => {
    const { factory: fn, data } = factory();
    expect(() => fn(data, ctx({ max: '101' }))).toThrow(BadRequestException);
    expect(() => fn(data, ctx({ page: '2' }))).toThrow(BadRequestException);
  });
});

describe('PaginationQuery', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  class ListQuery extends PaginationQuery({ defaultMax: 20, maxCap: 1000 }) {}

  const validate = (value: Record<string, string>) =>
    pipe.transform(value, { type: 'query', metatype: ListQuery });

  it('lets first and max through', async () => {
    await expect(validate({ first: '1', max: '2' })).resolves.toBeInstanceOf(
      ListQuery,
    );
  });

  it.each(REMOVED_PAGINATION_NAMES.map((name) => [name]))(
    'refuses the removed name %s as an unknown parameter',
    async (name) => {
      await expect(validate({ [name]: '1' })).rejects.toThrow(
        BadRequestException,
      );
    },
  );
});

describe('ApiPagination', () => {
  class Docs {
    @ApiPagination({ defaultMax: 10, maxCap: 100 })
    list() {}

    @ApiOptionalPagination()
    optionalList() {}
  }

  it('documents first and max only', () => {
    const params = Reflect.getMetadata(
      'swagger/apiParameters',
      Docs.prototype.list,
    ) as {
      name: string;
      deprecated?: boolean;
      schema: { maximum?: number; default?: number };
    }[];
    const byName = Object.fromEntries(params.map((p) => [p.name, p]));
    expect(Object.keys(byName).sort()).toEqual(['first', 'max']);
    expect(byName.max.schema).toMatchObject({ maximum: 100, default: 10 });
    expect(byName.first.schema).toMatchObject({ minimum: 0, default: 0 });
    expect(byName.first.deprecated).toBeFalsy();
  });

  it('does not document an unconditional max for an opt-in list', () => {
    const params = Reflect.getMetadata(
      'swagger/apiParameters',
      Docs.prototype.optionalList,
    ) as { name: string; required: boolean; schema: Record<string, number> }[];
    const max = params.find((param) => param.name === 'max');
    expect(max).toMatchObject({ required: false, schema: { maximum: 1000 } });
    expect(max?.schema).not.toHaveProperty('default');
  });
});
