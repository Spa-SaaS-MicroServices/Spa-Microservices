// Validator JSON Schema từ components của OpenAPI 1.0.1 (docs/contracts), dùng ajv của root
// devDependencies như scripts/check-contracts.mjs. Đổi `nullable` (OAS 3.0) sang JSON Schema.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const assert = require('node:assert/strict');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const YAML = require('yaml');

const root = join(__dirname, '..', '..', '..');

function toJsonSchema(node) {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (!node || typeof node !== 'object') return node;
  const schema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'example' || key === 'nullable') continue;
    schema[key] = key === 'properties' ? mapValues(value) : toJsonSchema(value);
  }
  if (node.nullable === true) {
    if (node.$ref) return { anyOf: [{ $ref: node.$ref }, { type: 'null' }] };
    if (typeof schema.type === 'string') schema.type = [schema.type, 'null'];
    if (Array.isArray(schema.enum) && !schema.enum.includes(null)) schema.enum.push(null);
  }
  return schema;
}
function mapValues(properties) {
  return Object.fromEntries(
    Object.entries(properties).map(([name, value]) => [name, toJsonSchema(value)]),
  );
}

const cache = new Map();
/** contract('booking')('Appointment', value) → { ok, errors } */
function contract(service) {
  if (!cache.has(service)) {
    const file = join(root, 'docs', 'contracts', `${service}-service.openapi.yaml`);
    const doc = YAML.parse(readFileSync(file, 'utf8'));
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ $id: service, components: toJsonSchema(doc.components) });
    cache.set(service, { ajv, doc });
  }
  const { ajv } = cache.get(service);
  return (schemaName, value) => {
    const validate = ajv.getSchema(`${service}#/components/schemas/${schemaName}`);
    if (!validate) throw new Error(`Không có schema ${service}.${schemaName}`);
    return { ok: validate(value), errors: validate.errors };
  };
}

function assertContract(service, schemaName, value) {
  const { ok, errors } = contract(service)(schemaName, value);
  assert.ok(ok, `${service}.${schemaName}: ${JSON.stringify(errors, null, 1)}`);
}

function openApi(service) {
  contract(service);
  return cache.get(service).doc;
}

module.exports = { contract, assertContract, openApi };
