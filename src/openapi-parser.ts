import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isPlainObject } from "./json.js";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export interface ParameterSchema {
  type?: string;
  ref?: string;
  items?: ParameterSchema;
}

export interface OperationParameter {
  name: string;
  required: boolean;
  schema?: ParameterSchema;
}

export interface ApiOperation {
  method: HttpMethod;
  path: string;
  basePath: string;
  operationId: string;
  tag: string;
  summary: string;
  queryParameters: OperationParameter[];
  pathParameters: OperationParameter[];
  bodyRequired?: boolean;
  bodySchema?: ParameterSchema;
}

interface SwaggerParameter {
  kind: "query" | "path" | "body";
  parameter: OperationParameter;
}

const METHODS = new Map<string, HttpMethod>([
  ["get", "GET"],
  ["post", "POST"],
  ["put", "PUT"],
  ["patch", "PATCH"],
  ["delete", "DELETE"],
  ["head", "HEAD"],
  ["options", "OPTIONS"]
]);

export function loadOperationsFromFile(apiPath: string): ApiOperation[] {
  const document: unknown = JSON.parse(readFileSync(apiPath, "utf8"));
  return extractOperations(document);
}

export function extractOperations(document: unknown): ApiOperation[] {
  if (!isPlainObject(document)) {
    throw new Error("Invalid Swagger document: expected an object.");
  }
  const paths = document.paths ?? {};
  if (!isPlainObject(paths)) {
    throw new Error("Invalid Swagger paths: expected an object.");
  }

  const operations: ApiOperation[] = [];
  const basePath = optionalString(document.basePath, "basePath") ?? "/api/v1";

  for (const [path, pathItem] of Object.entries(paths)) {
    if (path.startsWith("x-")) {
      continue;
    }
    if (!isPlainObject(pathItem)) {
      throw new Error(`Invalid Swagger path item for ${path}: expected an object.`);
    }

    for (const [rawMethod, operation] of Object.entries(pathItem)) {
      const method = METHODS.get(rawMethod);
      if (!method) {
        continue;
      }

      const label = `${method} ${path}`;
      if (!isPlainObject(operation)) {
        throw new Error(`Invalid operation for ${label}`);
      }

      const operationId = optionalString(operation.operationId, `operationId for ${label}`);
      if (!operationId) {
        throw new Error(`Missing operationId for ${label}`);
      }

      const parameters = mergeSwaggerParameters(
        parseParameters(pathItem.parameters, label),
        parseParameters(operation.parameters, label)
      );
      const declaredPathParameters = parameters
        .filter(({ kind }) => kind === "path")
        .map(({ parameter }) => parameter);
      const inferredPathParameters = extractTemplateParameters(path)
        .filter((name) => !declaredPathParameters.some((parameter) => parameter.name === name))
        .map((name) => ({ name, required: true }));
      const bodyParameter = parameters.find(({ kind }) => kind === "body")?.parameter;
      const tags = optionalArray(operation.tags, `tags for ${label}`);

      operations.push({
        method,
        path,
        basePath,
        operationId,
        tag: optionalString(tags[0], `first tag for ${label}`) ?? "default",
        summary: optionalString(operation.summary, `summary for ${label}`) ?? operationId,
        queryParameters: parameters
          .filter(({ kind }) => kind === "query")
          .map(({ parameter }) => parameter),
        pathParameters: [...declaredPathParameters, ...inferredPathParameters],
        ...(bodyParameter ? { bodyRequired: bodyParameter.required } : {}),
        ...(bodyParameter?.schema ? { bodySchema: bodyParameter.schema } : {})
      });
    }
  }

  return operations.sort((left, right) => left.operationId.localeCompare(right.operationId));
}

export function resolveApiJsonPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, "../api.json"),
    resolve(here, "../../api.json"),
    resolve(process.cwd(), "api.json")
  ];

  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(`Unable to locate api.json. Checked: ${candidates.join(", ")}`);
  }
  return found;
}

function extractTemplateParameters(path: string): string[] {
  return path.match(/\{[^}]+\}/g)?.map((segment) => segment.slice(1, -1)) ?? [];
}

function mergeSwaggerParameters(
  inherited: readonly SwaggerParameter[],
  operationParameters: readonly SwaggerParameter[]
): SwaggerParameter[] {
  const merged = [...inherited];
  const indexes = new Map(inherited.map((parameter, index) => [swaggerParameterKey(parameter), index]));

  for (const parameter of operationParameters) {
    const key = swaggerParameterKey(parameter);
    const inheritedIndex = indexes.get(key);
    if (inheritedIndex === undefined) {
      indexes.set(key, merged.length);
      merged.push(parameter);
    } else {
      merged[inheritedIndex] = parameter;
    }
  }

  return merged;
}

function swaggerParameterKey({ kind, parameter }: SwaggerParameter): string {
  return `${kind}\0${parameter.name}`;
}

function parseParameters(value: unknown, operationLabel: string): SwaggerParameter[] {
  return optionalArray(value, `parameters for ${operationLabel}`).map((input) => {
    if (!isPlainObject(input)) {
      throw new Error(`Invalid Swagger parameter for ${operationLabel}: expected an object.`);
    }
    const { name, in: kind, required } = input;
    if (typeof name !== "string" || !name.trim()) {
      throw new Error(`Swagger parameter is missing a name for ${operationLabel}`);
    }
    if (kind !== "query" && kind !== "path" && kind !== "body") {
      throw new Error(
        `Unsupported Swagger parameter location "${typeof kind === "string" ? kind : ""}" for ${operationLabel}: ${name}`
      );
    }
    if (required != null && typeof required !== "boolean") {
      throw new Error(`Invalid Swagger required flag for ${name} in ${operationLabel}: expected a boolean.`);
    }

    const schema = parseSchema(input.schema ?? input, `${name} in ${operationLabel}`);
    return {
      kind,
      parameter: {
        name,
        required: required ?? false,
        ...(Object.keys(schema).length > 0 ? { schema } : {})
      }
    };
  });
}

function parseSchema(value: unknown, label: string, field = "schema"): ParameterSchema {
  if (!isPlainObject(value)) {
    throw new Error(`Invalid Swagger ${field} for ${label}: expected an object.`);
  }
  const type = optionalString(value.type, `${field}.type for ${label}`);
  const ref = optionalString(value.$ref, `${field}.$ref for ${label}`);
  const items = value.items == null ? undefined : parseSchema(value.items, label, `${field}.items`);
  return {
    ...(type ? { type } : {}),
    ...(ref ? { ref } : {}),
    ...(items ? { items } : {})
  };
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`Invalid Swagger ${label}: expected a string.`);
  }
  return value;
}

function optionalArray(value: unknown, label: string): unknown[] {
  if (value == null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error(`Invalid Swagger ${label}: expected an array.`);
  }
  return value;
}
