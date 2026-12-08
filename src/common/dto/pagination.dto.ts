import {
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
  applyDecorators,
} from '@nestjs/common';
import { ApiPropertyOptional, ApiQuery } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import type { Request } from 'express';

/**
 * The admin API's one pagination convention, Keycloak's: `first` (how many
 * results to skip, default 0) and `max` (how many to return, a default and a
 * cap per endpoint). Values are non-negative integers; a value that is not,
 * or a `max` over the cap, is refused with a 400.
 *
 * Endpoints that used other names before 0.32.0 still accept them as
 * deprecated aliases, mapped onto first/max (removed in 1.0 with `/api/v1`):
 * - `page` (1-based) and `limit`: first = (page - 1) * limit, max = limit
 * - `offset` and `limit`: first = offset, max = limit
 * - `skip` and `take`: first = skip, max = take
 * - `limit`: max = limit
 * When a canonical name and an alias are both given, the canonical name wins.
 */
export type PaginationAliases = 'page' | 'offset' | 'skip' | 'limit';

export interface PaginationOptions {
  /** `max` when the request does not say. */
  defaultMax: number;
  /** The largest `max` accepted. */
  maxCap: number;
  /** The deprecated names this endpoint used before 0.32.0. */
  aliases?: PaginationAliases;
}

/** A resolved page: skip `first` results and return at most `max`. */
export interface PageRequest {
  first: number;
  max: number;
}

/** The largest `first` accepted (PostgreSQL's integer range). */
export const MAX_FIRST = 2_147_483_647;

/** The deprecated query names each alias style accepts. */
const ALIAS_NAMES: Record<PaginationAliases, readonly string[]> = {
  page: ['page', 'limit'],
  offset: ['offset', 'limit'],
  skip: ['skip', 'take'],
  limit: ['limit'],
};

/** The query names an endpoint with these options reads. */
export function paginationQueryNames(options: PaginationOptions): string[] {
  return [
    'first',
    'max',
    ...(options.aliases ? ALIAS_NAMES[options.aliases] : []),
  ];
}

/**
 * Reads one query value as an integer >= `min`. An absent or empty value is
 * undefined; anything else that is not a plain decimal integer (a sign, a
 * fraction, a repeated parameter) is a 400.
 */
function readInt(
  query: Record<string, unknown>,
  name: string,
  min: number,
  errors: string[],
): number | undefined {
  const raw = query[name];
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^\d{1,16}$/.test(raw)) {
    errors.push(`${name} must be an integer`);
    return undefined;
  }
  const value = Number(raw);
  if (value < min) {
    errors.push(`${name} must not be less than ${min}`);
    return undefined;
  }
  return value;
}

/**
 * Resolves `first`/`max` (or this endpoint's deprecated aliases) from a
 * request's query. Throws a 400 listing every bad value.
 */
export function resolvePagination(
  query: Record<string, unknown> | undefined,
  options: PaginationOptions,
): PageRequest {
  const q = query ?? {};
  const errors: string[] = [];
  const first = readInt(q, 'first', 0, errors);
  const max = readInt(q, 'max', 1, errors);

  let aliasFirst: number | undefined;
  let aliasMax: number | undefined;
  switch (options.aliases) {
    case 'page': {
      const limit = readInt(q, 'limit', 1, errors);
      const page = readInt(q, 'page', 1, errors);
      aliasMax = limit;
      if (page !== undefined) {
        aliasFirst = (page - 1) * (max ?? limit ?? options.defaultMax);
      }
      break;
    }
    case 'offset':
      aliasFirst = readInt(q, 'offset', 0, errors);
      aliasMax = readInt(q, 'limit', 1, errors);
      break;
    case 'skip':
      aliasFirst = readInt(q, 'skip', 0, errors);
      aliasMax = readInt(q, 'take', 1, errors);
      break;
    case 'limit':
      aliasMax = readInt(q, 'limit', 1, errors);
      break;
  }

  const resolved: PageRequest = {
    first: first ?? aliasFirst ?? 0,
    max: max ?? aliasMax ?? options.defaultMax,
  };
  if (errors.length === 0) {
    const maxName = max !== undefined ? 'max' : aliasName(options, 'max');
    if (resolved.max > options.maxCap) {
      errors.push(`${maxName} must not be greater than ${options.maxCap}`);
    }
    if (resolved.first > MAX_FIRST) {
      const firstName =
        first !== undefined ? 'first' : aliasName(options, 'first');
      errors.push(`${firstName} must not be greater than ${MAX_FIRST}`);
    }
  }
  if (errors.length > 0) throw new BadRequestException(errors);
  return resolved;
}

/** The deprecated name that stands for `first` or `max` with these options. */
function aliasName(options: PaginationOptions, of: 'first' | 'max'): string {
  switch (options.aliases) {
    case 'page':
      return of === 'first' ? 'page' : 'limit';
    case 'offset':
      return of === 'first' ? 'offset' : 'limit';
    case 'skip':
      return of === 'first' ? 'skip' : 'take';
    case 'limit':
      return of === 'first' ? 'first' : 'limit';
    default:
      return of;
  }
}

/**
 * The handler parameter for a paged list: `@Pagination(OPTIONS) page:
 * PageRequest`. It reads only the pagination names, so the endpoint's other
 * query parameters are untouched; document them with `ApiPagination`.
 */
export const Pagination = createParamDecorator(
  (options: PaginationOptions, ctx: ExecutionContext): PageRequest => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return resolvePagination(req.query, options);
  },
);

/** OpenAPI descriptions of the pagination parameters. */
function paginationDocs(options: PaginationOptions) {
  const deprecated = 'Deprecated alias, removed in 1.0: use';
  const docs: {
    name: string;
    description: string;
    deprecated?: boolean;
    minimum: number;
    maximum?: number;
    default?: number;
  }[] = [
    {
      name: 'first',
      description: 'How many results to skip (offset).',
      minimum: 0,
      maximum: MAX_FIRST,
      default: 0,
    },
    {
      name: 'max',
      description: `How many results to return, at most ${options.maxCap}.`,
      minimum: 1,
      maximum: options.maxCap,
      default: options.defaultMax,
    },
  ];
  const alias = (name: string, description: string, maximum?: number) =>
    docs.push({
      name,
      description: `${deprecated} ${description}`,
      deprecated: true,
      minimum: name === 'page' || name === 'limit' || name === 'take' ? 1 : 0,
      maximum,
    });
  switch (options.aliases) {
    case 'page':
      alias('page', '`first` (1-based page: first = (page - 1) * max).');
      alias('limit', '`max`.', options.maxCap);
      break;
    case 'offset':
      alias('offset', '`first`.');
      alias('limit', '`max`.', options.maxCap);
      break;
    case 'skip':
      alias('skip', '`first`.');
      alias('take', '`max`.', options.maxCap);
      break;
    case 'limit':
      alias('limit', '`max`.', options.maxCap);
      break;
  }
  return docs;
}

/** Documents `first`/`max` and the deprecated aliases of a paged list. */
export function ApiPagination(options: PaginationOptions) {
  return applyDecorators(
    ...paginationDocs(options).map(({ name, description, ...schema }) =>
      ApiQuery({
        name,
        required: false,
        description,
        deprecated: schema.deprecated,
        schema: {
          type: 'integer',
          minimum: schema.minimum,
          maximum: schema.maximum,
          default: schema.default,
        },
      }),
    ),
  );
}

/**
 * Base class for a list endpoint's query DTO: declares the pagination names
 * this endpoint reads, so the global ValidationPipe (forbidNonWhitelisted)
 * lets them through and still refuses the others, and documents them. The
 * values are checked by `@Pagination(options)`.
 */
export function PaginationQuery(options: PaginationOptions) {
  // The fields are only declared (no initializer is emitted): a name this
  // endpoint does not read must not exist on the instance, or
  // forbidNonWhitelisted would refuse it. The decorators are applied below,
  // to this endpoint's names only.
  class PaginationQueryDto {
    declare first?: string;
    declare max?: string;
    declare page?: string;
    declare limit?: string;
    declare offset?: string;
    declare skip?: string;
    declare take?: string;
  }
  for (const d of paginationDocs(options)) {
    applyDecorators(
      ApiPropertyOptional({
        type: 'integer',
        description: d.description,
        deprecated: d.deprecated,
        minimum: d.minimum,
        maximum: d.maximum,
        default: d.default,
      }),
      IsOptional(),
    )(PaginationQueryDto.prototype, d.name);
  }
  return PaginationQueryDto;
}
