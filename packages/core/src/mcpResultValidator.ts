// The validator that checks a tool's structured content against the tool's `outputSchema`, for the MCP client and for
// mcpTasks/outputCheck.ts. JSON Schema 2020-12 reads `format` as a note, and says that a check of it "MUST be disabled
// by default" (https://json-schema.org/draft/2020-12/json-schema-validation#section-7.2.1). The MCP client's default
// validators check it. A booking whose time names no zone, as Python writes a `datetime`, then read as a failed tool
// after the booking was made. This validator refuses a value only when its schema refuses it without the formats too.

import { DefaultJsonSchemaValidator } from '@modelcontextprotocol/client/_shims';
import type { JsonSchemaType, JsonSchemaValidator, jsonSchemaValidator } from '@modelcontextprotocol/client';

// The keywords whose value is data to compare, where `format` is a field like any other.
const DATA = new Set(['const', 'enum']);
// The keywords whose keys are names, where a field of the data may be called `format`, `const` or `enum`.
const NAMED = new Set([
  'properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependentRequired', 'dependencies',
]);

function withoutFormats(schema: unknown, named = false): unknown {
  if (Array.isArray(schema)) {
    return schema.map((item) => withoutFormats(item));
  }
  if (typeof schema !== 'object' || schema === null) {
    return schema;
  }
  return Object.fromEntries(Object.entries(schema)
    .filter(([key]) => named || key !== 'format')
    .map(([key, value]) => [key, !named && DATA.has(key) ? value : withoutFormats(value, !named && NAMED.has(key))]));
}

export class ResultValidator implements jsonSchemaValidator {
  private readonly asWritten = new DefaultJsonSchemaValidator();
  // A validator of its own, since Ajv answers a schema that has an `$id` with the one it first compiled under it.
  private readonly noFormats = new DefaultJsonSchemaValidator();

  // The check of each schema, by the schema's text, since Ajv keeps every schema it compiled. A task's result asks for
  // its check again each time (mcpTasks/outputCheck.ts), and each reading of the tool list gives new objects.
  private readonly checks = new Map<string, JsonSchemaValidator<unknown>>();

  getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    const text = JSON.stringify(schema);
    const check = this.checks.get(text) ?? this.newCheck(schema);
    this.checks.set(text, check);
    return check as JsonSchemaValidator<T>;
  }

  // The schema as written comes first: without its formats, a `oneOf` of a date and a time matches both.
  private newCheck(schema: JsonSchemaType): JsonSchemaValidator<unknown> {
    const check = this.asWritten.getValidator(schema);
    let checkWithoutFormats: JsonSchemaValidator<unknown> | undefined;
    return (value) => {
      const checked = check(value);
      if (checked.valid) {
        return checked;
      }
      // Built once, at the first value the schema as written refuses.
      checkWithoutFormats ??= this.noFormats.getValidator(withoutFormats(schema) as JsonSchemaType);
      return checkWithoutFormats(value);
    };
  }
}
