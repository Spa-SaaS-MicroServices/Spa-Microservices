import SwaggerParser from '@apidevtools/swagger-parser';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));

export const services = ['identity', 'catalog', 'workforce', 'booking', 'payment', 'notification'];
export function validateExample(value, schema, schemas, path = '$') {
  if (value === null && schema.nullable) return;
  if (schema.$ref)
    return validateExample(value, schemas[schema.$ref.split('/').at(-1)], schemas, path);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path}: invalid enum`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(`${path}: object required`);
    for (const key of schema.required ?? [])
      if (!(key in value)) throw new Error(`${path}.${key}: required`);
    for (const [key, field] of Object.entries(value)) {
      if (!schema.properties?.[key]) {
        if (schema.additionalProperties === false) throw new Error(`${path}.${key}: unknown`);
      } else validateExample(field, schema.properties[key], schemas, `${path}.${key}`);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) throw new Error(`${path}: array required`);
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity))
      throw new Error(`${path}: array length`);
    value.forEach((v, i) => validateExample(v, schema.items, schemas, `${path}[${i}]`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') throw new Error(`${path}: string required`);
    if (value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity))
      throw new Error(`${path}: string length`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      throw new Error(`${path}: pattern`);
    if (
      schema.format === 'uuid' &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    )
      throw new Error(`${path}: uuid`);
    if (schema.format === 'date-time' && !Number.isFinite(Date.parse(value)))
      throw new Error(`${path}: date-time`);
    if (schema.format === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value))
      throw new Error(`${path}: email`);
  } else if (['number', 'integer'].includes(schema.type)) {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      (schema.type === 'integer' && !Number.isInteger(value))
    )
      throw new Error(`${path}: number required`);
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))
      throw new Error(`${path}: range`);
  } else if (schema.type === 'boolean' && typeof value !== 'boolean')
    throw new Error(`${path}: boolean required`);
}

let count = 0;
const ids = new Set();
let baselineVersion;
let frozenAt;
const draftLabel = /\[đề xuất[^\]]*\]/iu;
for (const name of services) {
  const file = `docs/contracts/${name}-service.openapi.yaml`;
  const raw = parse(readFileSync(file, 'utf8'));
  baselineVersion ??= raw['x-baseline-version'];
  frozenAt ??= raw['x-baseline-frozen-at'];
  if (
    raw['x-baseline-status'] !== 'frozen' ||
    raw['x-baseline-version'] !== baselineVersion ||
    (raw.info.version !== baselineVersion &&
      !(
        ['identity', 'catalog', 'notification'].includes(name) &&
        raw.info.version === '1.1.0' &&
        raw['x-approved-extension'] === 'CR-001'
      )) ||
    raw['x-baseline-frozen-at'] !== frozenAt ||
    !/^\d{4}-\d{2}-\d{2}$/.test(frozenAt ?? '') ||
    draftLabel.test(JSON.stringify(raw))
  )
    throw new Error(
      `${file}: baseline must be frozen with a consistent version/date and no pending decisions`,
    );
  if (name === 'booking') {
    for (const key of ['AppointmentItem', 'AssignedAppointmentItem']) {
      const props = raw.components.schemas[key].properties;
      if ('staffCommissionRate' in props || 'serviceCommissionRate' in props)
        throw new Error(`${file}: internal commission snapshots must not be public HTTP fields`);
    }
  }
  if (name === 'catalog' && 'commissionRate' in raw.components.schemas.PublicService.properties)
    throw new Error(`${file}: PublicService must not expose commissionRate`);
  await SwaggerParser.validate(file);
  // Cashier lookup fixtures must preserve ADR14 field-level privacy.
  const cashierLookups =
    name === 'identity'
      ? [
          ['/internal/customers', 'get'],
          ['/internal/walk-in-customers', 'post'],
        ]
      : name === 'booking'
        ? [
            ['/branches/{branchId}/customers', 'get'],
            ['/branches/{branchId}/walk-in-customers', 'post'],
          ]
        : [];
  for (const [path, method] of cashierLookups) {
    const operation = raw.paths[path][method];
    for (const [status, response] of Object.entries(operation.responses)) {
      if (!status.startsWith('2')) continue;
      const example = response.content?.['application/json']?.example;
      const customers = example?.items ?? [example];
      for (const customer of customers) {
        if (
          !customer ||
          customer.email !== null ||
          Object.keys(customer).some(
            (field) => !['id', 'fullName', 'phone', 'email'].includes(field),
          )
        )
          throw new Error(`${file} ${path}: cashier example exposes fields outside ADR14`);
      }
    }
  }
  if (name === 'identity') {
    const register = raw.components.schemas.Register;
    if (
      register.additionalProperties !== false ||
      ['claimProfileId', 'oldCustomerId'].some((field) => field in register.properties)
    )
      throw new Error(`${file}: register must not accept implicit profile claims in P0`);
  }
  for (const [path, methods] of Object.entries(raw.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      if (!operation['x-roles']?.length) throw new Error(`${file} ${path}: roles missing`);
      if (ids.has(operation.operationId))
        throw new Error(`Duplicate operationId ${operation.operationId}`);
      ids.add(operation.operationId);
      const request = operation.requestBody?.content?.['application/json'];
      if (request?.example)
        validateExample(request.example, request.schema, raw.components.schemas);
      for (const response of Object.values(operation.responses)) {
        const json = response.content?.['application/json'];
        if (json?.example) validateExample(json.example, json.schema, raw.components.schemas);
      }
      count++;
    }
  }
}
const decisionDocs = [
  'README.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  ...readdirSync('docs')
    .filter((p) => p.endsWith('.md'))
    .map((p) => `docs/${p}`),
  'docs/contracts/README.md',
  'docs/contracts/events.md',
];
for (const file of decisionDocs) {
  if (draftLabel.test(readFileSync(file, 'utf8')))
    throw new Error(`${file}: unresolved proposal label in frozen baseline`);
}
const events = readFileSync('docs/contracts/events.md', 'utf8').matchAll(
  /```json\s*\n([\s\S]*?)\n```/g,
);
const blocks = [...events].map((x) => JSON.parse(x[1]));
if (blocks.length !== 2 || !blocks[0].$schema || blocks[1].type !== 'appointment.completed.v1')
  throw new Error('Event schema/example missing');
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateEvent = ajv.compile(blocks[0]);
if (!validateEvent(blocks[1])) throw new Error(JSON.stringify(validateEvent.errors));
const invalidEvent = structuredClone(blocks[1]);
delete invalidEvent.eventId;
if (validateEvent(invalidEvent))
  throw new Error('Event validator failed to reject missing eventId');
const payload = blocks[1].payload.appointment;
if (
  payload.tenantId !== blocks[1].tenantId ||
  payload.id !== blocks[1].aggregateId ||
  payload.status !== 'COMPLETED'
)
  throw new Error('Event business identity mismatch');
console.log(
  `Validated frozen baseline ${baselineVersion} / ${services.length} OpenAPI specs / ${count} operations / event schema + example + negative case.`,
);
