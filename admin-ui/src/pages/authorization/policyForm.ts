import {
  CONDITION_CATEGORIES,
  CONDITION_OPERATORS,
  type AuthPolicy,
  type ConditionCategory,
  type PolicyCondition,
  type PolicyInput,
} from '../../api/authorization';
import { translate, type TranslationKey, type Vars } from '../../i18n';

/**
 * Validation messages. These functions run in the form's event handlers and
 * while the policy pages render, so the `authorization` namespace is loaded.
 */
const tr = (key: TranslationKey<'authorization'>, vars?: Vars) => translate('authorization', key, vars);

/** The policy form: the conditions are edited as JSON, one list per category. */
export interface PolicyFormState {
  name: string;
  description: string;
  effect: 'ALLOW' | 'DENY';
  priority: string;
  logic: 'AND' | 'OR';
  clientId: string;
  enabled: boolean;
  conditions: Record<ConditionCategory, string>;
}

/** The category labels, as keys of the `authorization` namespace. */
export const CATEGORY_LABEL_KEYS = {
  subjectConditions: 'category.subjectConditions',
  resourceConditions: 'category.resourceConditions',
  actionConditions: 'category.actionConditions',
  environmentConditions: 'category.environmentConditions',
} as const satisfies Record<ConditionCategory, TranslationKey<'authorization'>>;

export const CATEGORY_EXAMPLES: Record<ConditionCategory, string> = {
  subjectConditions: '[{ "field": "subject.roles", "operator": "contains", "value": "admin" }]',
  resourceConditions: '[{ "field": "resource.type", "operator": "equals", "value": "report" }]',
  actionConditions: '[{ "field": "action", "operator": "in", "value": ["read", "list"] }]',
  environmentConditions:
    '[{ "field": "environment.ip", "operator": "ipInRange", "value": "203.0.113.0/24" }]',
};

const OPERATORS: ReadonlySet<string> = new Set(CONDITION_OPERATORS);

export function emptyPolicyForm(): PolicyFormState {
  return {
    name: '',
    description: '',
    effect: 'ALLOW',
    priority: '0',
    logic: 'AND',
    clientId: '',
    enabled: true,
    conditions: {
      subjectConditions: '[]',
      resourceConditions: '[]',
      actionConditions: '[]',
      environmentConditions: '[]',
    },
  };
}

export function policyFormFrom(policy: AuthPolicy): PolicyFormState {
  const list = (c: PolicyCondition[] | null | undefined) =>
    JSON.stringify(Array.isArray(c) ? c : [], null, 2);
  return {
    name: policy.name,
    description: policy.description ?? '',
    effect: policy.effect === 'DENY' ? 'DENY' : 'ALLOW',
    priority: String(policy.priority ?? 0),
    logic: policy.logic === 'OR' ? 'OR' : 'AND',
    clientId: policy.clientId ?? '',
    enabled: policy.enabled,
    conditions: {
      subjectConditions: list(policy.subjectConditions),
      resourceConditions: list(policy.resourceConditions),
      actionConditions: list(policy.actionConditions),
      environmentConditions: list(policy.environmentConditions),
    },
  };
}

/** What is wrong with one condition, as the server would refuse it; null if nothing. */
function conditionProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return tr('validation.notObject');
  }
  const c = raw as Record<string, unknown>;
  if (typeof c['field'] !== 'string' || c['field'].trim() === '') {
    return tr('validation.fieldRequired');
  }
  const operator = c['operator'];
  if (typeof operator !== 'string' || !OPERATORS.has(operator)) {
    return tr('validation.unknownOperator', {
      operator: String(operator),
      operators: CONDITION_OPERATORS.join(', '),
    });
  }
  if (!Object.prototype.hasOwnProperty.call(c, 'value')) return tr('validation.valueRequired');
  const value = c['value'];
  if ((operator === 'in' || operator === 'notIn') && !Array.isArray(value)) {
    return tr('validation.needsArray', { operator });
  }
  if (
    (operator === 'greaterThan' || operator === 'lessThan') &&
    !(typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && !isNaN(Number(value))))
  ) {
    return tr('validation.needsNumber', { operator });
  }
  if ((operator === 'matches' || operator === 'ipInRange') && typeof value !== 'string') {
    return tr('validation.needsString', { operator });
  }
  return null;
}

/** Parses one category's JSON: the list, or the problem with it. */
export function parseConditions(text: string): { conditions?: PolicyCondition[]; error?: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { conditions: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { error: tr('validation.invalidJson') };
  }
  if (!Array.isArray(parsed)) {
    return { error: tr('validation.notArray') };
  }
  for (let i = 0; i < parsed.length; i++) {
    const problem = conditionProblem(parsed[i]);
    if (problem) return { error: tr('validation.condition', { index: i + 1, problem }) };
  }
  return { conditions: parsed as PolicyCondition[] };
}

export type PolicyFormErrors = Partial<Record<ConditionCategory | 'priority', string>>;

/**
 * The request body for the form, or the errors that stop it being sent.
 * `forUpdate` sends `null` for an emptied description or client, so the
 * server clears them.
 */
export function policyInputFrom(
  form: PolicyFormState,
  forUpdate: boolean,
): { input?: PolicyInput; errors: PolicyFormErrors } {
  const errors: PolicyFormErrors = {};
  const priority = Number(form.priority);
  if (form.priority.trim() === '' || !Number.isInteger(priority) || priority < 0) {
    errors.priority = tr('validation.priority');
  }
  const lists: Partial<Record<ConditionCategory, PolicyCondition[]>> = {};
  for (const category of CONDITION_CATEGORIES) {
    const { conditions, error } = parseConditions(form.conditions[category]);
    if (error) errors[category] = error;
    else lists[category] = conditions;
  }
  if (Object.keys(errors).length > 0) return { errors };

  const description = form.description.trim();
  const clientId = form.clientId.trim();
  return {
    errors,
    input: {
      name: form.name.trim(),
      description: description || (forUpdate ? null : undefined),
      enabled: form.enabled,
      effect: form.effect,
      priority,
      logic: form.logic,
      clientId: clientId || (forUpdate ? null : undefined),
      ...lists,
    },
  };
}

/** A short summary of a policy's conditions for the list. */
export function conditionSummary(policy: AuthPolicy): string {
  const parts = CONDITION_CATEGORIES.flatMap((category) => {
    const list = policy[category];
    return Array.isArray(list) ? list.map((c) => `${c.field} ${c.operator} ${JSON.stringify(c.value)}`) : [];
  });
  return parts.length ? parts.join('; ') : tr('list.noConditions');
}
