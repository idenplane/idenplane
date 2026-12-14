import type { PaginationOptions } from '../../common/dto/pagination.dto.js';

/** GET /users and /roles/:roleName/users. */
export const USERS_PAGE: PaginationOptions = { defaultMax: 20, maxCap: 1000 };
