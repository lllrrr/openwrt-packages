#!/usr/bin/env node
// Zero-dependency OpenAPI 3.1 structural validator + router.rs drift checker.
// Pure Node.js stdlib only (no yaml/npm dependencies).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = path.join(ROOT, 'docs', 'openapi-v4.yaml');
const ROUTER_PATH = path.join(ROOT, 'zorad', 'crates', 'zora-api', 'src', 'router.rs');
const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'trace'];
const PR24_FIELDS = [
  'sqlite_only',
  'history_mode',
  'storage_tier',
  'active_history_db_path',
  'configured_history_db_path',
  'restart_required',
];

function fail(message) {
  console.error(`OpenAPI check FAILED: ${message}`);
  process.exit(1);
}

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (line[i + 1] === "'") i += 1;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).replace(/\s+$/, '');
    }
  }
  return line.replace(/\s+$/, '');
}

function splitKeyValue(content) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (content[i + 1] === "'") i += 1;
        else inSingle = false;
      }
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
    else if (ch === ':' && depth === 0) {
      const next = content[i + 1];
      if (next === undefined || /\s/.test(next)) {
        return { key: content.slice(0, i).trim(), value: content.slice(i + 1).trim() };
      }
    }
  }
  return null;
}

function splitFlowItems(text) {
  const items = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inDouble) {
      current += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      current += ch;
      if (ch === "'") {
        if (text[i + 1] === "'") {
          current += text[i + 1];
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
    } else if (ch === ']' || ch === '}') {
      depth -= 1;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '') items.push(current.trim());
  return items;
}

function parseYamlScalar(raw) {
  const text = raw.trim();
  if (text === '[]') return [];
  if (text === '{}') return {};
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    return inner === '' ? [] : splitFlowItems(inner).map(parseYamlScalar);
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const inner = text.slice(1, -1).trim();
    const obj = {};
    if (inner === '') return obj;
    for (const item of splitFlowItems(inner)) {
      const kv = splitKeyValue(item);
      if (!kv) fail(`invalid flow mapping item: ${item}`);
      obj[String(parseYamlScalar(kv.key))] = parseYamlScalar(kv.value);
    }
    return obj;
  }
  if (text.startsWith('"')) {
    if (!text.endsWith('"') || text.length < 2) fail(`unterminated double quote: ${text}`);
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2) fail(`unterminated single quote: ${text}`);
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (/^-?[0-9]+$/.test(text)) return Number(text);
  if (/^-?[0-9]+\.[0-9]+$/.test(text)) return Number(text);
  return text;
}

function parseYaml(text) {
  const rawLines = text.replace(/\r\n/g, '\n').split('\n');
  let pos = 0;

  function peek() {
    while (pos < rawLines.length) {
      const raw = rawLines[pos];
      const trimmed = raw.trim();
      if (trimmed === '' || trimmed === '---' || trimmed === '...' || trimmed.startsWith('#')) {
        pos += 1;
        continue;
      }
      const indentMatch = raw.match(/^[ \t]*/);
      const prefix = indentMatch ? indentMatch[0] : '';
      if (prefix.includes('\t')) fail(`tab indentation is not valid YAML at line ${pos + 1}`);
      const indent = prefix.length;
      const content = stripYamlComment(raw.slice(indent));
      if (content === '') {
        pos += 1;
        continue;
      }
      return { indent, content };
    }
    return null;
  }

  function parseBlockScalar(style, parentIndent) {
    const lines = [];
    let baseIndent = null;
    while (pos < rawLines.length) {
      const raw = rawLines[pos];
      if (raw.trim() === '') {
        lines.push('');
        pos += 1;
        continue;
      }
      const indent = raw.match(/^ */)[0].length;
      if (indent <= parentIndent) break;
      if (baseIndent === null) baseIndent = indent;
      if (indent < baseIndent) break;
      lines.push(raw.slice(baseIndent));
      pos += 1;
    }
    let out;
    if (style.startsWith('>')) {
      out = '';
      for (const line of lines) {
        if (line.trim() === '') {
          if (out !== '' && !out.endsWith('\n')) out += '\n';
        } else {
          const part = line.trim();
          if (out !== '' && !out.endsWith('\n')) out += ' ';
          out += part;
        }
      }
    } else {
      out = lines.join('\n');
    }
    if (style.endsWith('-')) out = out.replace(/\n+$/, '').replace(/\s+$/, '');
    else if (!out.endsWith('\n')) out += '\n';
    return out;
  }

  function parseBlock(indent) {
    const first = peek();
    if (!first) return null;
    if (first.indent < indent) return null;
    const effectiveIndent = first.indent;
    if (first.content === '-' || first.content.startsWith('- ')) {
      return parseSequence(effectiveIndent);
    }
    return parseMapping(effectiveIndent);
  }

  function parseSequence(indent) {
    const arr = [];
    while (true) {
      const current = peek();
      if (!current || current.indent < indent) break;
      if (current.indent > indent) fail(`unexpected indentation near: ${current.content}`);
      if (!(current.content === '-' || current.content.startsWith('- '))) break;
      const itemText = current.content === '-' ? '' : current.content.slice(2).trim();
      pos += 1;
      if (itemText === '') {
        const next = peek();
        if (next && next.indent > indent) arr.push(parseBlock(next.indent));
        else arr.push(null);
        continue;
      }
      const kv = splitKeyValue(itemText);
      if (kv) {
        const obj = {};
        const key = String(parseYamlScalar(kv.key));
        if (kv.value === '') {
          const next = peek();
          if (next && next.indent > indent) obj[key] = parseBlock(next.indent);
          else obj[key] = null;
        } else if (/^[>|][+-]?$/.test(kv.value)) {
          obj[key] = parseBlockScalar(kv.value, indent);
        } else {
          obj[key] = parseYamlScalar(kv.value);
        }
        const next = peek();
        if (next && next.indent > indent) {
          const more = parseMapping(next.indent);
          if (more && typeof more === 'object' && !Array.isArray(more)) {
            Object.assign(obj, more);
          }
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlScalar(itemText));
      }
    }
    return arr;
  }

  function parseMapping(indent) {
    const obj = {};
    while (true) {
      const current = peek();
      if (!current || current.indent < indent) break;
      if (current.indent > indent) fail(`unexpected indentation near: ${current.content}`);
      if (current.content === '-' || current.content.startsWith('- ')) break;
      const kv = splitKeyValue(current.content);
      if (!kv) fail(`invalid mapping line: ${current.content}`);
      let key;
      try {
        key = String(parseYamlScalar(kv.key));
      } catch (err) {
        fail(`invalid mapping key ${kv.key}: ${err.message}`);
      }
      pos += 1;
      if (kv.value === '') {
        const next = peek();
        if (next && next.indent > indent) obj[key] = parseBlock(next.indent);
        else obj[key] = null;
      } else if (/^[>|][+-]?$/.test(kv.value)) {
        obj[key] = parseBlockScalar(kv.value, indent);
      } else {
        obj[key] = parseYamlScalar(kv.value);
      }
    }
    return obj;
  }

  const first = peek();
  if (!first) fail('empty YAML document');
  const doc = parseBlock(first.indent);
  if (peek()) fail(`unexpected trailing YAML content near: ${peek().content}`);
  return doc;
}

function normalizePath(p) {
  return p
    .replace(/\{\*([A-Za-z0-9_]+)\}/g, '{$1}')
    .replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function extractRouterRoutes(source) {
  const nestMatch = source.match(/\.nest\(\s*["']([^"']+)["']/);
  const prefix = nestMatch ? nestMatch[1].replace(/\/+$/, '') : '';
  const apiStart = source.indexOf('let api_routes');
  const nestAt = nestMatch ? nestMatch.index : -1;
  const scanSource =
    apiStart >= 0 && nestAt > apiStart ? source.slice(apiStart, nestAt) : source;
  const routes = [];
  let searchFrom = 0;
  while (true) {
    const at = scanSource.indexOf('.route(', searchFrom);
    if (at < 0) break;
    let i = at + '.route('.length;
    let depth = 1;
    let quote = null;
    let escaped = false;
    while (i < scanSource.length && depth > 0) {
      const ch = scanSource[i];
      if (quote === '"') {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') quote = null;
      } else if (quote === "'") {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === "'") quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      i += 1;
    }
    if (depth !== 0) fail('unbalanced .route() call in router.rs');
    const args = scanSource.slice(at + '.route('.length, i - 1);
    const pathMatch = args.match(/^\s*["']([^"']+)["']\s*,/);
    if (!pathMatch) {
      searchFrom = i;
      continue;
    }
    const routePath = pathMatch[1];
    const handlers = args.slice(pathMatch[0].length);
    const methodMatches = [...handlers.matchAll(/\b(get|post|put|delete|patch|options|head|trace)\s*\(/gi)];
    if (methodMatches.length === 0) {
      fail(`route ${routePath} has no recognizable HTTP method wrapper in router.rs`);
    }
    for (const match of methodMatches) {
      const joined = prefix
        ? `${prefix}/${routePath.replace(/^\/+/, '')}`
        : routePath;
      routes.push({ method: match[1].toLowerCase(), path: normalizePath(joined) });
    }
    searchFrom = i;
  }
  if (routes.length === 0) fail('no .route(...) entries parsed from router.rs');
  return routes;
}

function resolveRef(doc, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    fail(`invalid $ref (must be local JSON pointer): ${String(ref)}`);
  }
  const parts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = doc;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object' || !(part in cur)) {
      fail(`broken $ref target: ${ref} (missing ${part})`);
    }
    cur = cur[part];
  }
  return cur;
}

function collectAndValidateRefs(doc) {
  let count = 0;
  const visit = (node, trail) => {
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${trail}[${idx}]`));
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref') {
        if (typeof value !== 'string') fail(`$ref must be string at ${trail}`);
        resolveRef(doc, value);
        count += 1;
      } else {
        visit(value, `${trail}.${key}`);
      }
    }
  };
  visit(doc, '$');
  return count;
}

function isPlanned(pathItem, operation) {
  return (
    (pathItem && pathItem['x-status'] === 'planned') ||
    (operation && operation['x-status'] === 'planned')
  );
}

function main() {
  if (!fs.existsSync(SPEC_PATH)) fail(`missing spec ${SPEC_PATH}`);
  if (!fs.existsSync(ROUTER_PATH)) fail(`missing router ${ROUTER_PATH}`);

  const specText = fs.readFileSync(SPEC_PATH, 'utf8');
  const doc = parseYaml(specText);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    fail('OpenAPI document root must be a mapping');
  }
  if (doc.openapi !== '3.1.0') fail(`openapi must be 3.1.0, got ${String(doc.openapi)}`);
  if (!doc.info || typeof doc.info !== 'object') fail('missing info object');
  if (typeof doc.info.title !== 'string' || !doc.info.title.trim()) fail('missing info.title');
  if (typeof doc.info.version !== 'string' || !doc.info.version.trim()) fail('missing info.version');
  if (!doc.paths || typeof doc.paths !== 'object' || Array.isArray(doc.paths)) fail('missing paths map');
  if (Object.keys(doc.paths).length === 0) fail('paths map is empty');

  const schemes = doc.components && doc.components.securitySchemes;
  if (!schemes || typeof schemes !== 'object' || !schemes.BearerAuth) {
    fail('missing components.securitySchemes.BearerAuth');
  }
  if (schemes.BearerAuth.type !== 'http' || schemes.BearerAuth.scheme !== 'bearer') {
    fail('BearerAuth must be type: http, scheme: bearer');
  }

  const operationIds = new Map();
  const liveSpecOperations = new Map();
  let operationCount = 0;

  for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
    if (!pathKey.startsWith('/')) fail(`path must start with /: ${pathKey}`);
    if (!pathItem || typeof pathItem !== 'object' || Array.isArray(pathItem)) {
      fail(`path item must be an object: ${pathKey}`);
    }
    for (const [methodKey, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.includes(methodKey.toLowerCase())) continue;
      const method = methodKey.toLowerCase();
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
        fail(`operation must be an object: ${method.toUpperCase()} ${pathKey}`);
      }
      operationCount += 1;
      if (typeof operation.operationId !== 'string' || !operation.operationId.trim()) {
        fail(`missing operationId: ${method.toUpperCase()} ${pathKey}`);
      }
      if (operationIds.has(operation.operationId)) {
        fail(
          `duplicate operationId ${operation.operationId} at ${method.toUpperCase()} ${pathKey} and ${operationIds.get(operation.operationId)}`,
        );
      }
      operationIds.set(operation.operationId, `${method.toUpperCase()} ${pathKey}`);
      if (!operation.responses || typeof operation.responses !== 'object' || Array.isArray(operation.responses)) {
        fail(`missing responses object: ${method.toUpperCase()} ${pathKey}`);
      }
      const responseKeys = Object.keys(operation.responses);
      if (responseKeys.length === 0) fail(`empty responses: ${method.toUpperCase()} ${pathKey}`);
      for (const code of responseKeys) {
        if (!/^[1-5][0-9]{2}$/.test(code) && code !== 'default') {
          fail(`invalid response status key '${code}' at ${method.toUpperCase()} ${pathKey}`);
        }
        const response = operation.responses[code];
        if (!response || typeof response !== 'object' || Array.isArray(response)) {
          fail(`response ${code} must be an object at ${method.toUpperCase()} ${pathKey}`);
        }
        if (response.$ref) {
          resolveRef(doc, response.$ref);
        } else if (typeof response.description !== 'string') {
          fail(`response ${code} missing description at ${method.toUpperCase()} ${pathKey}`);
        }
      }
      const planned = isPlanned(pathItem, operation);
      if (planned) {
        if (operation['x-status'] !== 'planned' && pathItem['x-status'] !== 'planned') {
          fail(`planned operation must carry x-status: planned: ${method.toUpperCase()} ${pathKey}`);
        }
      } else {
        liveSpecOperations.set(`${method.toUpperCase()} ${pathKey}`, operation);
      }
    }
  }

  const refCount = collectAndValidateRefs(doc);

  // PR #24 contract fields must stay documented in capabilities + storagestatus schemas.
  for (const schemaName of ['CapabilitiesResponse', 'StorageStatusResponse']) {
    const schema = doc.components?.schemas?.[schemaName];
    if (!schema || !schema.properties) fail(`missing schema ${schemaName}`);
    for (const field of PR24_FIELDS) {
      if (!(field in schema.properties)) {
        fail(`schema ${schemaName} missing PR #24 field '${field}'`);
      }
    }
  }
  const errSchema = doc.components?.schemas?.ErrorResponse;
  if (!errSchema || !errSchema.properties?.success || !errSchema.properties?.error) {
    fail('ErrorResponse schema must define success and error fields');
  }

  // Module broker paths are now live and must NOT be marked x-status: planned.
  const moduleBrokerPaths = [
    ['get', '/api/v1/modules'],
    ['get', '/api/v1/modules/{id}/status'],
    ['get', '/api/v1/modules/{id}/ui/{path}'],
    ['post', '/api/v1/modules/{id}/{action}'],
  ];
  for (const [method, modPath] of moduleBrokerPaths) {
    const item = doc.paths[modPath];
    if (!item || !item[method]) fail(`missing live module broker path ${method.toUpperCase()} ${modPath}`);
    if (isPlanned(item, item[method])) {
      fail(`live module broker route must not be marked x-status: planned: ${method.toUpperCase()} ${modPath}`);
    }
  }

  // Cross-check every live axum route in router.rs exists as a non-planned operation.
  const routerRaw = fs.readFileSync(ROUTER_PATH, 'utf8');
  const testModAt = routerRaw.indexOf('#[cfg(test)]');
  const routerSource = testModAt >= 0 ? routerRaw.slice(0, testModAt) : routerRaw;
  const routerRoutes = extractRouterRoutes(routerSource);
  const liveRouteSet = new Set();
  for (const route of routerRoutes) {
    const key = `${route.method.toUpperCase()} ${route.path}`;
    if (liveRouteSet.has(key)) fail(`duplicate router route ${key}`);
    liveRouteSet.add(key);
    const pathItem = doc.paths[route.path];
    if (!pathItem) fail(`router.rs route missing from OpenAPI paths: ${key}`);
    const operation = pathItem[route.method];
    if (!operation) fail(`router.rs route missing from OpenAPI: ${key}`);
    if (isPlanned(pathItem, operation)) fail(`live router.rs route is marked planned in spec: ${key}`);
  }

  // Reverse check: no unregistered live operations (CORS OPTIONS and planned modules are allowed).
  const liveSpecPaths = new Set([...liveRouteSet].map((k) => k.split(' ')[1]));
  for (const [key] of liveSpecOperations) {
    const [method, pathKey] = key.split(' ');
    if (method === 'OPTIONS' && liveSpecPaths.has(pathKey)) continue;
    if (!liveRouteSet.has(key)) {
      fail(`OpenAPI documents live route not registered in router.rs: ${key}`);
    }
  }

  console.log(
    `OpenAPI OK: ${operationCount} operations, ${routerRoutes.length} live router routes, ${refCount} $ref targets resolved, module broker routes live.`,
  );
}

try {
  main();
} catch (err) {
  fail(err && err.stack ? err.stack : String(err));
}
