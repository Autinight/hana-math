// Single-source ActionRegistry for Hana Math multi-action tools.
// From one canonical ActionDefinition map, derives:
//   1. rawSchema (standard JSON Schema) and recursive strictSchema (OpenAI/GPT strict mode)
//   2. per-action allowedKeysByAction & requiredKeysByAction (zero hand-maintained whitelists)
//   3. runtime validator that strips optional nulls and rejects wrong-action / unknown fields
//   4. machine-readable action examples and metadata (sideEffects, permissions)
// Also exports a real strict JSON Schema validator used by contract tests.

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

function makeError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function assertCheck(ok, code, message) {
  if (!ok) throw makeError(code, message);
}

function schemaAllowsNull(schema) {
  if (!schema || typeof schema !== 'object') return false;
  if (schema.type === 'null') return true;
  if (Array.isArray(schema.type) && schema.type.includes('null')) return true;
  if (Array.isArray(schema.anyOf) && schema.anyOf.some((b) => schemaAllowsNull(b))) return true;
  return false;
}

export function nullableSchema(schema) {
  if (schemaAllowsNull(schema)) return schema;
  const { description, ...inner } = schema;
  return { ...(description ? { description } : {}), anyOf: [inner, { type: 'null' }] };
}

/**
 * Recursively convert a JSON Schema object into OpenAI / GPT Strict Schema form:
 * - Every object schema with `properties` gets `additionalProperties: false` and lists ALL declared
 *   `properties` in `required`.
 * - Every originally-optional property accepts `null` via `{ anyOf: [strictInner, { type: 'null' }] }`
 *   (unless it already accepts `null`).
 */
export function strictifyJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema.anyOf)) {
    return { ...schema, anyOf: schema.anyOf.map(strictifyJsonSchema) };
  }
  if (schema.type === 'array') {
    return { ...schema, items: strictifyJsonSchema(schema.items) };
  }
  if (schema.type === 'object' && schema.properties && typeof schema.properties === 'object') {
    const origRequired = new Set(Array.isArray(schema.required) ? schema.required : []);
    const nextProps = {};
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      const strictProp = strictifyJsonSchema(propSchema);
      nextProps[key] = origRequired.has(key) ? strictProp : nullableSchema(strictProp);
    }
    return {
      ...schema,
      additionalProperties: false,
      properties: nextProps,
      required: Object.keys(nextProps),
    };
  }
  return schema;
}

/**
 * Real JSON Schema validator for Strict Schema compliance checking (no bypassing).
 * Validates types, enums, const, patterns, bounds, required keys, additionalProperties:false,
 * anyOf branches, and nested arrays/objects.
 */
export function validateStrictJsonSchemaValue(value, schema, fieldPath = '$') {
  const errors = [];
  function visit(val, sch, p) {
    if (!sch || typeof sch !== 'object') return;
    if (Array.isArray(sch.anyOf)) {
      const branchResults = sch.anyOf.map((branch) => validateStrictJsonSchemaValue(val, branch, p));
      if (branchResults.some((r) => r.ok)) return;
      errors.push(`${p}: value did not match any anyOf branch (${branchResults.map((r) => r.errors[0]).filter(Boolean).join('; ')})`);
      return;
    }
    if (Object.hasOwn(sch, 'const')) {
      if (val !== sch.const) errors.push(`${p}: expected const ${JSON.stringify(sch.const)}`);
      return;
    }
    if (Array.isArray(sch.enum)) {
      if (!sch.enum.includes(val)) errors.push(`${p}: value ${JSON.stringify(val)} not in enum [${sch.enum.join(', ')}]`);
    }
    const allowedTypes = Array.isArray(sch.type) ? sch.type : (typeof sch.type === 'string' ? [sch.type] : null);
    if (allowedTypes) {
      if (val === null) {
        if (!allowedTypes.includes('null')) errors.push(`${p}: null not allowed (expected ${allowedTypes.join('|')})`);
        return;
      }
      const actual = Array.isArray(val) ? 'array' : (typeof val === 'number' && Number.isInteger(val) ? 'integer' : typeof val);
      const matches = allowedTypes.includes(actual) || (actual === 'integer' && allowedTypes.includes('number'));
      if (!matches) {
        errors.push(`${p}: expected ${allowedTypes.join('|')}, got ${actual}`);
        return;
      }
    }
    if (typeof val === 'string') {
      if (typeof sch.minLength === 'number' && val.length < sch.minLength) {
        errors.push(`${p}: length ${val.length} < minLength ${sch.minLength}`);
      }
      if (typeof sch.maxLength === 'number' && val.length > sch.maxLength) {
        errors.push(`${p}: length ${val.length} > maxLength ${sch.maxLength}`);
      }
      if (typeof sch.pattern === 'string' && !new RegExp(sch.pattern).test(val)) {
        errors.push(`${p}: string "${val}" does not match pattern ${sch.pattern}`);
      }
      return;
    }
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) errors.push(`${p}: number must be finite`);
      if (typeof sch.minimum === 'number' && val < sch.minimum) errors.push(`${p}: ${val} < minimum ${sch.minimum}`);
      if (typeof sch.maximum === 'number' && val > sch.maximum) errors.push(`${p}: ${val} > maximum ${sch.maximum}`);
      return;
    }
    if (Array.isArray(val)) {
      if (typeof sch.minItems === 'number' && val.length < sch.minItems) errors.push(`${p}: length ${val.length} < minItems ${sch.minItems}`);
      if (typeof sch.maxItems === 'number' && val.length > sch.maxItems) errors.push(`${p}: length ${val.length} > maxItems ${sch.maxItems}`);
      if (sch.items) {
        for (let i = 0; i < val.length; i += 1) visit(val[i], sch.items, `${p}[${i}]`);
      }
      return;
    }
    if (isPlainObject(val)) {
      const props = sch.properties || {};
      const required = Array.isArray(sch.required) ? sch.required : [];
      for (const reqKey of required) {
        if (!Object.hasOwn(val, reqKey)) {
          errors.push(`${p}: missing required property "${reqKey}"`);
        }
      }
      const keys = Object.keys(val);
      if (typeof sch.maxProperties === 'number' && keys.length > sch.maxProperties) {
        errors.push(`${p}: property count ${keys.length} > maxProperties ${sch.maxProperties}`);
      }
      for (const key of keys) {
        if (Object.hasOwn(props, key)) {
          visit(val[key], props[key], `${p}.${key}`);
        } else if (sch.additionalProperties === false) {
          errors.push(`${p}: unknown property "${key}" (additionalProperties: false)`);
        } else if (sch.additionalProperties && typeof sch.additionalProperties === 'object') {
          if (sch.propertyNames) visit(key, sch.propertyNames, `${p}.<key:${key}>`);
          visit(val[key], sch.additionalProperties, `${p}.${key}`);
        }
      }
    }
  }
  visit(value, schema, fieldPath);
  return { ok: errors.length === 0, errors };
}

/**
 * Recursively pad missing OPTIONAL (nullable) properties with `null` to simulate how a
 * strict-schema LLM provider serializes a shorthand call. Never fabricates non-nullable
 * required properties (those remain missing and fail strict validation).
 */
export function padStrictNullableFields(value, schema) {
  if (value === null || value === undefined || !schema || typeof schema !== 'object') return value;
  if (Array.isArray(schema.anyOf)) {
    const nonNull = schema.anyOf.find((b) => b && b.type !== 'null');
    return nonNull ? padStrictNullableFields(value, nonNull) : value;
  }
  if (schema.type === 'array' && Array.isArray(value)) {
    return value.map((item) => padStrictNullableFields(item, schema.items));
  }
  if (schema.type === 'object' && isPlainObject(value) && schema.properties) {
    const out = {};
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (Object.hasOwn(value, key)) {
        out[key] = padStrictNullableFields(value[key], propSchema);
      } else if (schemaAllowsNull(propSchema)) {
        out[key] = null;
      }
    }
    // Preserve any unknown keys so strict validation still catches them!
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) out[key] = value[key];
    }
    return out;
  }
  return value;
}

/**
 * Recursive runtime validator against a non-strict rawSchema.
 * Strips `null` values on optional fields (sent by strict-schema providers) and rejects
 * missing required fields, unknown keys, wrong types, pattern/enum/bound violations.
 */
export function validateAgainstRawSchema(value, schema, { fieldPath = '$', errorCode = 'INVALID_INPUT' } = {}) {
  if (!schema || typeof schema !== 'object') return value;
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.type)) {
    const result = validateStrictJsonSchemaValue(value, schema, fieldPath);
    assertCheck(result.ok, errorCode, `${fieldPath} does not match the declared alternatives`);
    return value;
  }
  if (schema.type === 'object') {
    assertCheck(isPlainObject(value), errorCode, `${fieldPath} must be a plain object`);
    const props = schema.properties || {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    for (const key of Object.keys(value)) {
      assertCheck(Object.hasOwn(props, key), errorCode, `Unknown parameter "${key}" at ${fieldPath}`);
    }
    const cleaned = {};
    for (const reqKey of required) {
      assertCheck(
        Object.hasOwn(value, reqKey) && value[reqKey] !== undefined && value[reqKey] !== null,
        errorCode,
        `Required parameter "${reqKey}" is missing or null at ${fieldPath}`,
      );
    }
    for (const [key, propVal] of Object.entries(value)) {
      if (propVal === undefined) continue;
      if (propVal === null) continue; // Optional null stripped cleanly
      cleaned[key] = validateAgainstRawSchema(propVal, props[key], { fieldPath: `${fieldPath}.${key}`, errorCode });
    }
    return cleaned;
  }
  if (schema.type === 'array') {
    assertCheck(Array.isArray(value), errorCode, `${fieldPath} must be an array`);
    if (typeof schema.minItems === 'number') {
      assertCheck(value.length >= schema.minItems, errorCode, `${fieldPath} must contain at least ${schema.minItems} item(s)`);
    }
    if (typeof schema.maxItems === 'number') {
      assertCheck(value.length <= schema.maxItems, errorCode, `${fieldPath} must contain at most ${schema.maxItems} item(s)`);
    }
    return value.map((item, idx) => validateAgainstRawSchema(item, schema.items, { fieldPath: `${fieldPath}[${idx}]`, errorCode }));
  }
  if (schema.type === 'string') {
    assertCheck(typeof value === 'string' && !value.includes('\0'), errorCode, `${fieldPath} must be a string`);
    if (Array.isArray(schema.enum)) {
      assertCheck(schema.enum.includes(value), errorCode, `${fieldPath} must be one of: ${schema.enum.join(', ')}`);
    }
    if (typeof schema.pattern === 'string') {
      assertCheck(new RegExp(schema.pattern).test(value), errorCode, `${fieldPath} does not match pattern ${schema.pattern}`);
    }
    if (typeof schema.minLength === 'number') {
      assertCheck(value.length >= schema.minLength, errorCode, `${fieldPath} length must be >= ${schema.minLength}`);
    }
    if (typeof schema.maxLength === 'number') {
      assertCheck(value.length <= schema.maxLength, errorCode, `${fieldPath} length must be <= ${schema.maxLength}`);
    }
    return value;
  }
  if (schema.type === 'integer') {
    assertCheck(typeof value === 'number' && Number.isInteger(value), errorCode, `${fieldPath} must be an integer`);
    if (typeof schema.minimum === 'number') {
      assertCheck(value >= schema.minimum, errorCode, `${fieldPath} must be >= ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number') {
      assertCheck(value <= schema.maximum, errorCode, `${fieldPath} must be <= ${schema.maximum}`);
    }
    return value;
  }
  if (schema.type === 'boolean') {
    assertCheck(typeof value === 'boolean', errorCode, `${fieldPath} must be a boolean`);
    return value;
  }
  return value;
}

/**
 * Define a multi-action tool from a single source of truth.
 * Guarantees at load time that schema properties and per-action whitelists cannot drift.
 */
export function defineActionTool({
  name,
  description,
  defaultAction = null,
  sharedRequired = [],
  properties = {},
  actions = {},
}) {
  assertCheck(typeof name === 'string' && name.length > 0, 'ACTION_REGISTRY_INVALID', 'Tool name is required');
  const actionNames = Object.freeze(Object.keys(actions));
  assertCheck(actionNames.length > 0, 'ACTION_REGISTRY_INVALID', `${name}: at least one action is required`);
  if (defaultAction !== null) {
    assertCheck(actionNames.includes(defaultAction), 'ACTION_REGISTRY_INVALID', `${name}: defaultAction "${defaultAction}" not in actions`);
  }

  const propKeys = new Set(Object.keys(properties));
  for (const key of sharedRequired) {
    assertCheck(propKeys.has(key), 'ACTION_REGISTRY_INVALID', `${name}: sharedRequired "${key}" missing from properties`);
  }

  const referencedProps = new Set(sharedRequired);
  const allowedKeysByAction = {};
  const requiredKeysByAction = {};
  const actionSpecs = {};

  for (const [actionName, spec] of Object.entries(actions)) {
    const reqList = Array.isArray(spec?.required) ? spec.required : [];
    const optList = Array.isArray(spec?.optional) ? spec.optional : [];
    for (const k of [...reqList, ...optList]) {
      assertCheck(propKeys.has(k), 'ACTION_REGISTRY_INVALID',
        `${name}.${actionName}: parameter "${k}" is not declared in properties`);
      referencedProps.add(k);
    }
    const fieldList = [...new Set([...sharedRequired, ...reqList, ...optList])];
    const allowedSet = new Set(['action', ...fieldList]);
    const requiredList = Object.freeze([
      ...(defaultAction ? [] : ['action']),
      ...new Set([...sharedRequired, ...reqList]),
    ]);
    allowedKeysByAction[actionName] = allowedSet;
    requiredKeysByAction[actionName] = requiredList;
    actionSpecs[actionName] = Object.freeze({
      name: actionName,
      fields: Object.freeze(fieldList),
      required: requiredList,
      sideEffects: spec?.sideEffects !== false,
      permissions: Object.freeze(Array.isArray(spec?.permissions) ? [...spec.permissions] : []),
      example: spec?.example ? Object.freeze({ ...spec.example }) : null,
    });
  }

  for (const propKey of propKeys) {
    assertCheck(referencedProps.has(propKey), 'ACTION_REGISTRY_INVALID',
      `${name}: property "${propKey}" is declared in schema but not referenced by any action`);
  }

  const rawRequired = defaultAction ? [...sharedRequired] : ['action', ...sharedRequired];
  const rawSchema = {
    type: 'object',
    additionalProperties: false,
    ...(rawRequired.length > 0 ? { required: rawRequired } : {}),
    properties: {
      action: { type: 'string', enum: [...actionNames] },
      ...properties,
    },
  };
  const strictSchema = strictifyJsonSchema(rawSchema);

  function validateAndStrip(rawInput, { errorCode = 'INVALID_INPUT', checkActionRequired = false } = {}) {
    const cleaned = validateAgainstRawSchema(rawInput, rawSchema, { fieldPath: name, errorCode });
    const effectiveAction = typeof cleaned.action === 'string' ? cleaned.action : defaultAction;
    if (effectiveAction && Object.hasOwn(allowedKeysByAction, effectiveAction)) {
      const allowed = allowedKeysByAction[effectiveAction];
      for (const key of Object.keys(cleaned)) {
        assertCheck(allowed.has(key), errorCode,
          `Parameter "${key}" is not allowed for ${name}(action="${effectiveAction}")`);
      }
      if (checkActionRequired) {
        for (const reqKey of requiredKeysByAction[effectiveAction]) {
          assertCheck(Object.hasOwn(cleaned, reqKey) && cleaned[reqKey] !== undefined && cleaned[reqKey] !== null,
            errorCode,
            `Required parameter "${reqKey}" is missing for ${name}(action="${effectiveAction}")`);
        }
      }
    }
    return cleaned;
  }

  function exampleFor(action = null) {
    const key = (typeof action === 'string' && Object.hasOwn(actionSpecs, action))
      ? action
      : (defaultAction || actionNames[0]);
    return actionSpecs[key]?.example || null;
  }

  return Object.freeze({
    name,
    description,
    defaultAction,
    actionNames,
    rawSchema,
    strictSchema,
    allowedKeysByAction: Object.freeze(allowedKeysByAction),
    requiredKeysByAction: Object.freeze(requiredKeysByAction),
    actionSpecs: Object.freeze(actionSpecs),
    validateAndStrip,
    exampleFor,
  });
}
