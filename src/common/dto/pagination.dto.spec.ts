import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import {
  ApiPagination,
  MAX_FIRST,
  Pagination,
  PaginationQuery,
  paginationQueryNames,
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

  it('ignores aliases the endpoint does not accept', () => {
    expect(
      resolvePagination({ page: '3', limit: '10', offset: '5' }, plain),
    ).toEqual({ first: 0, max: 50 });
  });

  describe('page/limit aliases', () => {
    const opts: PaginationOptions = {
      defaultMax: 20,
      maxCap: 100,
      aliases: 'page',
    };

    it('maps page and limit onto first and max', () => {
      expect(resolvePagination({ page: '3', limit: '10' }, opts)).toEqual({
        first: 20,
        max: 10,
      });
      expect(resolvePagination({ page: '1' }, opts)).toEqual({
        first: 0,
        max: 20,
      });
      expect(resolvePagination({ page: '2' }, opts)).toEqual({
        first: 20,
        max: 20,
      });
      expect(resolvePagination({ limit: '5' }, opts)).toEqual({
        first: 0,
        max: 5,
      });
    });

    it('lets the canonical names win', () => {
      expect(
        resolvePagination(
          { first: '7', max: '3', page: '5', limit: '50' },
          opts,
        ),
      ).toEqual({ first: 7, max: 3 });
      // page with a canonical max: pages of max
      expect(resolvePagination({ page: '3', max: '4' }, opts)).toEqual({
        first: 8,
        max: 4,
      });
    });

    it('validates the aliases like the canonical names', () => {
      expect(errorsOf(() => resolvePagination({ page: '0' }, opts))).toEqual([
        'page must not be less than 1',
      ]);
      expect(errorsOf(() => resolvePagination({ limit: '101' }, opts))).toEqual(
        ['limit must not be greater than 100'],
      );
      expect(errorsOf(() => resolvePagination({ limit: 'x' }, opts))).toEqual([
        'limit must be an integer',
      ]);
    });
  });

  describe('offset/limit aliases', () => {
    const opts: PaginationOptions = {
      defaultMax: 1000,
      maxCap: 10000,
      aliases: 'offset',
    };

    it('maps offset and limit onto first and max', () => {
      expect(resolvePagination({ offset: '30', limit: '15' }, opts)).toEqual({
        first: 30,
        max: 15,
      });
    });

    it('lets the canonical names win', () => {
      expect(
        resolvePagination(
          { first: '1', offset: '30', max: '2', limit: '15' },
          opts,
        ),
      ).toEqual({ first: 1, max: 2 });
    });

    it('refuses limit over the cap and a negative offset', () => {
      expect(
        errorsOf(() => resolvePagination({ limit: '10001' }, opts)),
      ).toEqual(['limit must not be greater than 10000']);
      expect(errorsOf(() => resolvePagination({ offset: '-1' }, opts))).toEqual(
        ['offset must be an integer'],
      );
    });
  });

  describe('skip/take aliases', () => {
    const opts: PaginationOptions = {
      defaultMax: 20,
      maxCap: 1000,
      aliases: 'skip',
    };

    it('maps skip and take onto first and max', () => {
      expect(resolvePagination({ skip: '40', take: '10' }, opts)).toEqual({
        first: 40,
        max: 10,
      });
    });

    it('refuses take=0', () => {
      expect(errorsOf(() => resolvePagination({ take: '0' }, opts))).toEqual([
        'take must not be less than 1',
      ]);
    });
  });

  describe('limit alias', () => {
    const opts: PaginationOptions = {
      defaultMax: 10,
      maxCap: 100,
      aliases: 'limit',
    };

    it('maps limit onto max', () => {
      expect(resolvePagination({ limit: '30' }, opts)).toEqual({
        first: 0,
        max: 30,
      });
      expect(resolvePagination({ limit: '30', max: '5' }, opts)).toEqual({
        first: 0,
        max: 5,
      });
    });

    it('refuses limit over the cap', () => {
      expect(errorsOf(() => resolvePagination({ limit: '500' }, opts))).toEqual(
        ['limit must not be greater than 100'],
      );
    });
  });
});

describe('paginationQueryNames', () => {
  it('lists the canonical names and the endpoint aliases', () => {
    expect(paginationQueryNames(plain)).toEqual(['first', 'max']);
    expect(paginationQueryNames({ ...plain, aliases: 'skip' })).toEqual([
      'first',
      'max',
      'skip',
      'take',
    ]);
  });
});

describe('@Pagination', () => {
  const opts: PaginationOptions = {
    defaultMax: 20,
    maxCap: 100,
    aliases: 'page',
  };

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
    expect(fn(data, ctx({ page: '2', limit: '10', search: 'x' }))).toEqual({
      first: 10,
      max: 10,
    });
  });

  it('answers 400 on a bad value', () => {
    const { factory: fn, data } = factory();
    expect(() => fn(data, ctx({ max: '101' }))).toThrow(BadRequestException);
  });
});

describe('PaginationQuery', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });

  class ListQuery extends PaginationQuery({
    defaultMax: 20,
    maxCap: 1000,
    aliases: 'page',
  }) {}

  const validate = (value: Record<string, string>) =>
    pipe.transform(value, { type: 'query', metatype: ListQuery });

  it('lets the canonical names and this endpoint aliases through', async () => {
    await expect(
      validate({ first: '1', max: '2', page: '3', limit: '4' }),
    ).resolves.toBeInstanceOf(ListQuery);
  });

  it('still refuses the aliases of other endpoints', async () => {
    await expect(validate({ skip: '1' })).rejects.toThrow(BadRequestException);
    await expect(validate({ offset: '1' })).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('ApiPagination', () => {
  class Docs {
    @ApiPagination({ defaultMax: 10, maxCap: 100, aliases: 'limit' })
    list() {}
  }

  it('documents first/max and marks the aliases deprecated', () => {
    const params = Reflect.getMetadata(
      'swagger/apiParameters',
      Docs.prototype.list,
    ) as {
      name: string;
      deprecated?: boolean;
      schema: { maximum?: number; default?: number };
    }[];
    const byName = Object.fromEntries(params.map((p) => [p.name, p]));
    expect(Object.keys(byName).sort()).toEqual(['first', 'limit', 'max']);
    expect(byName.max.schema).toMatchObject({ maximum: 100, default: 10 });
    expect(byName.first.deprecated).toBeFalsy();
    expect(byName.limit.deprecated).toBe(true);
  });
});
