import { ValidateBy, type ValidationOptions } from 'class-validator';
import { isIpRange } from '../api-key-access.js';

/**
 * An IPv4 or IPv6 address or CIDR block, as an API key's `allowedIpRanges`
 * takes them. Anything else would match no client, so it is refused (400)
 * instead of being stored.
 */
export function IsIpRange(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isIpRange',
      validator: {
        validate: (value: unknown) => isIpRange(value),
        defaultMessage: (args) => {
          const values: unknown[] = Array.isArray(args?.value)
            ? args.value
            : [args?.value];
          const invalid = values
            .filter((v) => !isIpRange(v))
            .map((v) => JSON.stringify(v))
            .join(', ');
          return `${args?.property ?? 'value'} must contain only IPv4 or IPv6 addresses or CIDR blocks (e.g. 10.0.0.0/8, 2001:db8::/32); not valid: ${invalid}`;
        },
      },
    },
    options,
  );
}
