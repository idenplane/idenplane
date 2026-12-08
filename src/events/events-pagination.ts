import type { PaginationOptions } from '../common/dto/pagination.dto.js';

/** GET /events and /admin-events: 100 by default, up to 1000. */
export const EVENTS_PAGE: PaginationOptions = { defaultMax: 100, maxCap: 1000 };

/**
 * The event exports: 1000 by default, up to 10000; `offset`/`limit` are
 * deprecated aliases.
 */
export const EVENTS_EXPORT_PAGE: PaginationOptions = {
  defaultMax: 1000,
  maxCap: 10000,
  aliases: 'offset',
};
