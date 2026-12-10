#!/usr/bin/env node
// Genera lib/catalog/rest-catalog.json a partir de la descripción OpenAPI oficial de GitHub
// (github/rest-api-description). Uso: npm run catalog  [ruta-o-url-opcional]
import { readFile, writeFile } from "node:fs/promises";

const SRC =
  process.argv[2] ||
  "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json";
const OUT = new URL("../lib/catalog/rest-catalog.json", import.meta.url);

const spec = SRC.startsWith("http")
  ? await (await fetch(SRC)).json()
  : JSON.parse(await readFile(SRC, "utf8"));

const resolve = (obj, depth = 0) => {
  if (!obj || typeof obj !== "object" || depth > 12) return obj;
  if (obj.$ref) {
    const parts = obj.$ref.replace(/^#\//, "").split("/");
    let cur = spec;
    for (const p of parts) cur = cur?.[p.replace(/~1/g, "/").replace(/~0/g, "~")];
    return resolve(cur, depth + 1);
  }
  return obj;
};

const clean = (s, max = 140) => {
  if (!s) return "";
  let t = String(s).replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  // Strip tags until nothing changes (a single pass can leave "<scr<b>ipt>" → "<script>"), then any stray brackets.
  let previous;
  do {
    previous = t;
    t = t.replace(/<[^>]*>/g, "");
  } while (t !== previous);
  t = t
    .replace(/[<>]/g, "")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > max) t = t.slice(0, max - 1).trimEnd() + "…";
  return t;
};

const typeOf = (schema, depth = 0) => {
  schema = resolve(schema);
  if (!schema || depth > 4) return "any";
  if (schema.enum) {
    const vals = schema.enum.filter((v) => v !== null).map(String);
    const shown = vals.slice(0, 8).join("|");
    return `enum(${shown}${vals.length > 8 ? "|…" : ""})`;
  }
  const alts = schema.oneOf || schema.anyOf;
  if (alts) return [...new Set(alts.map((a) => typeOf(a, depth + 1)))].join(" | ");
  if (schema.allOf) return typeOf(schema.allOf[0], depth + 1);
  let t = Array.isArray(schema.type) ? schema.type.filter((x) => x !== "null").join("|") : schema.type;
  if (t === "array") return `${typeOf(schema.items, depth + 1)}[]`;
  if (!t && schema.properties) t = "object";
  return t || "any";
};

const collectProps = (schema, acc = { props: new Map(), required: new Set() }, depth = 0) => {
  schema = resolve(schema);
  if (!schema || depth > 6) return acc;
  for (const key of ["allOf", "oneOf", "anyOf"]) {
    if (schema[key]) for (const s of schema[key]) collectProps(s, acc, depth + 1);
  }
  if (schema.properties) {
    for (const [name, prop] of Object.entries(schema.properties)) {
      if (!acc.props.has(name)) acc.props.set(name, resolve(prop));
    }
  }
  if (Array.isArray(schema.required) && depth === 0) for (const r of schema.required) acc.required.add(r);
  return acc;
};

const METHODS = ["get", "post", "put", "patch", "delete", "head"];
const ops = [];
for (const [path, item] of Object.entries(spec.paths)) {
  const shared = (item.parameters || []).map((p) => resolve(p));
  for (const m of METHODS) {
    const op = item[m];
    if (!op) continue;
    const params = [...shared, ...(op.parameters || []).map((p) => resolve(p))]
      .filter((p) => p && p.in !== "header" && p.in !== "cookie")
      .map((p) => [p.name, p.in, p.required ? 1 : 0, typeOf(p.schema), clean(p.description, 120)]);
    let body = null;
    let bodyRequired = 0;
    const rb = resolve(op.requestBody);
    if (rb?.content) {
      bodyRequired = rb.required ? 1 : 0;
      const ct = Object.keys(rb.content)[0];
      const schema = resolve(rb.content[ct]?.schema);
      if (schema) {
        const { props, required } = collectProps(schema);
        if (props.size) {
          body = [...props.entries()].map(([name, prop]) => [
            name,
            typeOf(prop),
            required.has(name) ? 1 : 0,
            clean(prop.description, 120),
          ]);
        } else {
          body = [["(body)", typeOf(schema), bodyRequired, clean(schema.description, 120) || ct]];
        }
      }
    }
    const gh = op["x-github"] || {};
    ops.push({
      id: op.operationId,
      m: m.toUpperCase(),
      p: path,
      s: clean(op.summary, 160),
      c: [gh.category, gh.subcategory].filter(Boolean).join("/"),
      doc: op.externalDocs?.url || "",
      ...(params.length ? { params } : {}),
      ...(body ? { body, br: bodyRequired } : {}),
      ...(op.deprecated ? { dep: 1 } : {}),
    });
  }
}

ops.sort((a, b) => a.p.localeCompare(b.p) || a.m.localeCompare(b.m));
const out = {
  source: "github/rest-api-description · descriptions/api.github.com/api.github.com.json",
  version: spec.info?.version,
  generated_at: new Date().toISOString().slice(0, 10),
  ops,
};
await writeFile(OUT, JSON.stringify(out));
console.log(`OK: ${ops.length} operaciones → ${OUT.pathname}`);
