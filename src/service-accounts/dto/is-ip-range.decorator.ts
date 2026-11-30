import { ValidateBy, type ValidationOptions } from 'class-validator';
import { isIpRange } from '../api-key-access.js';

/**
 * An IPv4 or IPv6 address or CIDR block, as an API key's `allowedIpRanges`
 * takes them. Anything else would match no client, so it is refused (400)
 * instead of being stored.
 *
 * The message names the invalid entries by position, without echoing them:
 * a response should not reflect request input (nor, from a valid neighbour
 * of an invalid entry, an internal address).
 */
export function IsIpRange(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isIpRange',
      validator: {
        validate: (value: unknown) => isIpRange(value),
        defaultMessage: (args) => {
          const property = args?.property ?? 'value';
          const where = Array.isArray(args?.value)
            ? (args.value as unknown[])
                .map((v, i) => (isIpRange(v) ? null : `${property}[${i}]`))
                .filter((v) => v !== null)
                .join(', ')
            : property;
          return `${where}: not an IPv4 or IPv6 address or CIDR block (for example 203.0.113.0/24 or 2001:db8::/32)`;
        },
      },
    },
    options,
  );
}
