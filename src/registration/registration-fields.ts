import { BadRequestException, Logger } from '@nestjs/common';
import type {
  CustomAttribute,
  Prisma,
  Realm,
  RegistrationField,
} from '@prisma/client';
import { isEmail } from 'class-validator';
import {
  regexPatternProblem,
  safeRegexTest,
} from '../authorization/safe-regex.js';
import {
  attributeValueProblem,
  registrationAttributeValue,
} from '../custom-attributes/attribute-values.js';
import { serverText } from '../theme/server-messages.js';

const logger = new Logger('RegistrationFields');
const refusedLinks = new Set<string>();
const warnedDefinitions = new Set<string>();

export function policyLink(
  realm: Realm,
  key: 'termsOfServiceUrl' | 'privacyPolicyUrl',
) {
  const value = realm[key];
  const id = realm.id + ':' + key;
  let href = null;
  if (value && /^\/(?![\\/])/.test(value) && !/[\r\n\t]/.test(value)) {
    href = value;
  } else if (value && URL.canParse(value)) {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol)) href = url.href;
  }
  if (href || !value) refusedLinks.delete(id);
  else if (!refusedLinks.has(id)) {
    refusedLinks.add(id);
    logger.warn(`Ignoring invalid ${key} in realm "${realm.name}"`);
  }
  return href;
}

type Definition = Pick<
  RegistrationField,
  | 'realmId'
  | 'name'
  | 'displayName'
  | 'type'
  | 'required'
  | 'options'
  | 'sortOrder'
> &
  Partial<
    Pick<
      RegistrationField,
      'id' | 'placeholder' | 'helpText' | 'validationPattern' | 'defaultValue'
    >
  > & { attribute?: CustomAttribute };

function optionsOf(attribute: CustomAttribute) {
  return Array.isArray(attribute.options)
    ? attribute.options.filter((v): v is string => typeof v === 'string')
    : [];
}

// A disabled field or a private attribute wins over a same-name public definition.
export async function registrationFields(
  db: Prisma.TransactionClient,
  realmId: string,
) {
  const [fields, attributes] = await Promise.all([
    db.registrationField.findMany({
      where: { realmId },
      orderBy: { sortOrder: 'asc' },
    }),
    db.customAttribute.findMany({
      where: { realmId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
  ]);
  const byName = new Map(attributes.map((a) => [a.name, a]));
  const result: Definition[] = [];
  for (const field of fields) {
    const attribute = byName.get(field.name);
    byName.delete(field.name);
    if (!field.enabled || (attribute && !attribute.showOnRegistration))
      continue;
    result.push({
      ...field,
      attribute,
      required: field.required || !!attribute?.required,
      defaultValue: field.type === 'password' ? null : field.defaultValue,
    });
  }
  for (const attribute of byName.values()) {
    if (attribute.showOnRegistration) result.push(attributeField(attribute));
  }
  return result.sort((a, b) => a.sortOrder - b.sortOrder);
}

// A 1.6.1 definition may contain a rule that no input could satisfy.
// Omit it from public forms as well as server validation, without changing the row.
export function publicField(field: Definition): Definition {
  const problems: string[] = [];
  const result = {
    ...field,
    displayName: field.displayName?.trim() || field.name,
  };
  if (
    field.validationPattern &&
    regexPatternProblem(patternForInput(field.validationPattern))
  ) {
    problems.push('invalid or unsafe validationPattern');
    result.validationPattern = null;
  }
  const attr = field.attribute;
  const emptySelect =
    field.type === 'select' && !field.options?.some((v) => v.trim());
  const emptyAttribute =
    attr?.type === 'select' && !optionsOf(attr).some((v) => v.trim());
  if (emptySelect || emptyAttribute) {
    problems.push('select with no options');
    if (emptySelect) result.type = 'text';
    if (emptyAttribute) result.attribute = { ...attr, type: 'text' };
  }
  if (result.defaultValue) {
    try {
      checkValue({ ...result, required: false }, result.defaultValue);
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
      problems.push('invalid defaultValue');
      result.defaultValue = null;
    }
  }
  const key = JSON.stringify([field.realmId, field.id ?? field.name]);
  if (problems.length && !warnedDefinitions.has(key)) {
    warnedDefinitions.add(key);
    logger.warn(
      `Skipping ${problems.join(', ')} in realm "${field.realmId}", registration field ${JSON.stringify(field.name)}`,
    );
  }
  return result;
}

export function fieldView(definition: Definition, raw?: unknown) {
  const field = publicField(definition);
  let value =
    field.type === 'password'
      ? ''
      : registrationAttributeValue(
          field.type,
          raw === undefined ? field.defaultValue : raw,
        );
  if (field.type === 'boolean' && value)
    value = ['1', 'yes', 'true'].includes(value.toLowerCase())
      ? 'true'
      : 'false';
  const selected = value.split(',').map((item) => item.trim());
  return {
    name: field.name,
    displayName: field.displayName,
    type: field.type,
    required: field.required,
    options: field.options,
    placeholder: field.placeholder,
    helpText: field.helpText,
    validationPattern: field.validationPattern,
    value,
    checked: ['true', '1', 'yes', 'on'].includes(value.toLowerCase()),
    multiOptions:
      field.type === 'multi-select'
        ? field.options.map((option) => ({
            value: option,
            selected: selected.includes(option),
          }))
        : [],
  };
}

function patternForInput(pattern: string) {
  // HTML pattern matches the whole input. Use the same rule on the server.
  return '^(?:' + pattern + ')$';
}

function checkValue(field: Definition, raw: unknown) {
  const { name, displayName, type, options, validationPattern } = field;
  const invalid = () =>
    new BadRequestException(`Invalid value for '${displayName || name}'`);
  if (
    raw !== undefined &&
    typeof raw !== 'string' &&
    !(
      type === 'multi-select' &&
      Array.isArray(raw) &&
      raw.every((v) => typeof v === 'string')
    )
  )
    throw invalid();
  let value = registrationAttributeValue(type, raw);
  if (type === 'checkbox') {
    if (['1', 'true', 'yes', 'on'].includes(value.toLowerCase()))
      value = 'true';
    else if (['', '0', 'false', 'no', 'off'].includes(value.toLowerCase()))
      value = 'false';
    else throw invalid();
  }
  if (field.required && (!value || (type === 'checkbox' && value !== 'true'))) {
    throw new BadRequestException(serverText('msgFieldRequired', displayName));
  }
  if (!value) return '';
  if (
    (type === 'email' && !isEmail(value)) ||
    (type === 'number' &&
      (!Number.isFinite(Number(value)) ||
        !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) ||
    (type !== 'password' &&
      attributeValueProblem(type, value, displayName, options)) ||
    (validationPattern &&
      !safeRegexTest(patternForInput(validationPattern), value))
  )
    throw invalid();
  const attr = field.attribute;
  if (
    attr &&
    (attributeValueProblem(
      attr.type,
      value,
      attr.displayName,
      optionsOf(attr),
    ) ||
      (attr.type === 'number' && !Number.isFinite(Number(value))))
  )
    throw invalid();
  return value;
}

export function validateDefinition(field: Partial<RegistrationField>) {
  if (
    field.name !== undefined &&
    (typeof field.name !== 'string' ||
      !field.name.trim() ||
      /[<>[\]\s]/.test(field.name) ||
      ['__proto__', 'constructor', 'prototype'].includes(field.name))
  )
    throw new BadRequestException(
      'name is not a valid registration field name',
    );
  if (field.displayName !== undefined && !field.displayName?.trim())
    throw new BadRequestException('displayName must not be empty');
  if (field.validationPattern) {
    const problem = regexPatternProblem(
      patternForInput(field.validationPattern),
    );
    if (problem) throw new BadRequestException('validationPattern: ' + problem);
  }
  if (field.type === 'select' && !field.options?.some((v) => v.trim()))
    throw new BadRequestException(
      'options must include a choice for a select field',
    );
  if (field.defaultValue) {
    if (field.type === 'password')
      throw new BadRequestException(
        'defaultValue must be empty for password fields',
      );
    checkValue(
      {
        realmId: '',
        name: '',
        displayName: '',
        type: 'text',
        sortOrder: 0,
        options: [],
        ...field,
        required: false,
      },
      field.defaultValue,
    );
  }
}

export function registrationValues(
  fields: Definition[],
  input: Record<string, unknown>,
  hosted = false,
) {
  const attributes: Prisma.UserAttributeCreateWithoutUserInput[] = [];
  const definitions: Prisma.CustomAttributeCreateManyInput[] = [];
  const custom = new Map<string, string>();
  const errors: string[] = [];
  for (const definition of fields) {
    const field = publicField(definition);
    const key = hosted ? 'attr_' + field.name : field.name;
    const raw = Object.hasOwn(input, key)
      ? input[key]
      : field.type === 'checkbox' && (hosted || field.required)
        ? 'false'
        : (field.defaultValue ?? undefined);
    let value: string;
    try {
      value = checkValue(field, raw);
    } catch (error) {
      if (hosted || !(error instanceof BadRequestException)) throw error;
      errors.push(`attributes.${field.name}: ${error.message}`);
      continue;
    }
    if (!value || field.type === 'password') continue;
    const { attribute, realmId, name, displayName } = field;
    custom.set(name, value);
    if (!attribute) {
      definitions.push({
        realmId,
        name,
        displayName,
        showOnRegistration: true,
        showOnProfile: false,
      });
    }
    attributes.push({
      value,
      attribute: {
        connect: attribute
          ? { id: attribute.id, realmId, showOnRegistration: true }
          : {
              realmId_name: { realmId, name },
              showOnRegistration: true,
              type: 'text',
              mapToOidcClaim: null,
            },
      },
    });
  }
  if (errors.length) throw new BadRequestException(errors);
  return {
    async userData(db: Prisma.TransactionClient) {
      // Two first sign-ups can need the same backing definition. Insert once
      // inside the account transaction and never connect to a private row.
      if (definitions.length)
        await db.customAttribute.createMany({
          data: definitions,
          skipDuplicates: true,
        });
      return attributes.length ? { attributes: { create: attributes } } : {};
    },
    custom: Object.fromEntries(custom),
  };
}

function attributeField(attribute: CustomAttribute) {
  return { ...attribute, attribute, options: optionsOf(attribute) };
}
