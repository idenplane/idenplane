import {
  applyDecorators,
  BadRequestException,
  type CallHandler,
  createParamDecorator,
  type ExecutionContext,
  type NestInterceptor,
  UseInterceptors,
} from '@nestjs/common';
import { ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
import type { Request } from 'express';
import { map } from 'rxjs';

/**
 * The admin API's one pagination convention, Keycloak's: `first` (how many
 * results to skip, default 0) and `max` (how many to return, a default and a
 * cap per endpoint). Values are non-negative integers; a value that is not,
 * or a `max` over the cap, is refused with a 400.
 *
 * The names some endpoints used before 0.32.0 (`page`, `limit`, `offset`,
 * `skip`, `take`) were deprecated aliases until 1.0 and are refused now, with
 * a 400 that says to use `first` and `max`. Opt-in lists retain their
 * previous behavior when neither `first` nor `max` is supplied.
 */
export interface PaginationOptions {
  /** `max` when the request does not say. */
  defaultMax: number;
  /** The largest `max` accepted. */
  maxCap: number;
}

/** A resolved page: skip `first` results and return at most `max`. */
export interface PageRequest {
  first: number;
  max: number;
}

/** The largest `first` accepted (PostgreSQL's integer range). */
export const MAX_FIRST = 2_147_483_647;

const OPTIONAL_PAGE: PaginationOptions = { defaultMax: 100, maxCap: 1000 };

/** The paging names removed in 1.0. */
export const REMOVED_PAGINATION_NAMES = [
  'page',
  'limit',
  'offset',
  'skip',
  'take',
] as const;

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || value === '';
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
  if (isAbsent(raw)) return undefined;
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
 * Resolves `first`/`max` from a request's query. Throws a 400 listing every
 * bad value and every removed paging name.
 */
export function resolvePagination(
  query: Record<string, unknown> | undefined,
  options: PaginationOptions,
): PageRequest {
  const q = query ?? {};
  const errors: string[] = [];
  for (const name of REMOVED_PAGINATION_NAMES) {
    if (q[name] !== undefined) {
      errors.push(`${name} is not supported: use first and max`);
    }
  }
  const first = readInt(q, 'first', 0, errors);
  const max = readInt(q, 'max', 1, errors);

  const resolved: PageRequest = {
    first: first ?? 0,
    max: max ?? options.defaultMax,
  };
  if (resolved.max > options.maxCap) {
    errors.push(`max must not be greater than ${options.maxCap}`);
  }
  if (resolved.first > MAX_FIRST) {
    errors.push(`first must not be greater than ${MAX_FIRST}`);
  }
  if (errors.length > 0) throw new BadRequestException(errors);
  return resolved;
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

/** Previously unpaged lists opt in when `first` or `max` is sent. */
export function resolveOptionalPagination(
  query: Record<string, unknown> | undefined,
): PageRequest | undefined {
  if (isAbsent(query?.first) && isAbsent(query?.max)) return undefined;
  return resolvePagination(query, OPTIONAL_PAGE);
}

export const OptionalPagination = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PageRequest | undefined =>
    resolveOptionalPagination(ctx.switchToHttp().getRequest<Request>().query),
);

/** OpenAPI descriptions of `first` and `max`. */
function paginationDocs(options: PaginationOptions, optional = false) {
  return [
    {
      name: 'first',
      description: 'How many results to skip (offset).',
      minimum: 0,
      maximum: MAX_FIRST,
      default: 0,
    },
    {
      name: 'max',
      description: optional
        ? `How many results to return, at most ${options.maxCap}. Defaults to ${options.defaultMax} when only first is set. Omit both to use the endpoint's default response.`
        : `How many results to return, at most ${options.maxCap}.`,
      minimum: 1,
      maximum: options.maxCap,
      ...(optional ? {} : { default: options.defaultMax }),
    },
  ];
}

/** Documents `first`/`max` of a paged list. */
export function ApiPagination(options: PaginationOptions, optional = false) {
  const parameters = paginationDocs(options, optional);
  return applyDecorators(
    ...parameters.map(({ name, description, ...schema }) =>
      ApiQuery({
        name,
        required: false,
        description,
        schema: { type: 'integer', ...schema },
      }),
    ),
  );
}

export function ApiOptionalPagination() {
  return applyDecorators(
    ApiPagination(OPTIONAL_PAGE, true),
    ApiResponse({ status: 400, description: 'Invalid first or max' }),
  );
}

class ListPaginationInterceptor implements NestInterceptor {
  constructor(private readonly fields: string[]) {}

  intercept(ctx: ExecutionContext, next: CallHandler) {
    const page = resolveOptionalPagination(
      ctx.switchToHttp().getRequest<Request>().query,
    );
    if (!page) return next.handle();

    const slice = (items: unknown[]) =>
      items.slice(page.first, page.first + page.max);
    return next.handle().pipe(
      map((result: unknown[] | Record<string, unknown[]>) => {
        if (Array.isArray(result)) return slice(result);
        return {
          ...result,
          ...Object.fromEntries(
            this.fields.map((key) => [key, slice(result[key])]),
          ),
        };
      }),
    );
  }
}

/** Pages a materialized list or the named lists in a response envelope. */
export function PaginateList(...fields: string[]) {
  return applyDecorators(
    ApiOptionalPagination(),
    UseInterceptors(new ListPaginationInterceptor(fields)),
  );
}

/**
 * Base class for a list endpoint's query DTO: declares `first` and `max`, so
 * the global ValidationPipe (forbidNonWhitelisted) lets them through and
 * still refuses the others, and documents them. The values are checked by
 * `@Pagination(options)`.
 */
export function PaginationQuery(options: PaginationOptions) {
  // The fields are only declared (no initializer is emitted), so an absent
  // value does not show up on the instance.
  class PaginationQueryDto {
    declare first?: string;
    declare max?: string;
  }
  for (const { name, ...schema } of paginationDocs(options)) {
    applyDecorators(
      ApiPropertyOptional({ type: 'integer', ...schema }),
      IsOptional(),
    )(PaginationQueryDto.prototype, name);
  }
  return PaginationQueryDto;
}
