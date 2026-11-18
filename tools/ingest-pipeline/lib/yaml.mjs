// tools/core/yaml.mjs — YAML 机制层标准版（API 并集，设计 §3.3 锁定表）。
//
// 归并来源：
//   parseYaml/stringifyYaml          ← DAT 版骨架；序列化器取 ssa 超集
//                                      （needsQuote 额外保护 `?`/反引号开头字符串）
//   dumpYaml/readYaml/writeYaml      ← card-kb 版原样并入（内建 fs，async）
//   readYamlFile/writeYamlFile       ← DAT 版原样并入（fs 注入式，可测性）
//
// 解析：js-yaml JSON_SCHEMA（时间戳保持字符串；CORE_SCHEMA 会转 Date 且无法 dump）。
// 序列化：确定性子集发射器（块风格、2 空格缩进、扁平集合走 [a, b] / {k: v} flow），
// 写出 diff 友好且字节稳定。

import * as yamlNs from 'js-yaml';
const yaml = yamlNs.default ?? yamlNs; // js-yaml 5.x is named-export ESM; 4.x ships default
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

export function parseYaml(text) {
  if (typeof text !== 'string') throw new Error('YAML parse failed: input is not a string');
  try {
    return yaml.load(text, { schema: yaml.JSON_SCHEMA });
  } catch (e) {
    throw new Error(`YAML parse failed: ${e.message}`);
  }
}

// JSON_SCHEMA 把 `2026-09-17T17:12:26` 解析成字符串；CORE_SCHEMA 把它解析成 Date，
// 而 js-yaml 无法 dump Date（CORE_SCHEMA 下报 "unacceptable kind of an object to dump
// [object Date]"），导致任何"读出再写回"的工具在时间戳键上直接抛错。
// 故 dumpYaml 写出前把 Date 统一降级为 ISO 字符串。
function datesToIso(obj) {
  if (obj instanceof Date) return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  if (Array.isArray(obj)) return obj.map(datesToIso);
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = datesToIso(v);
    return out;
  }
  return obj;
}

export function dumpYaml(obj) {
  return yaml.dump(datesToIso(obj), {
    lineWidth: -1, // no wrap — 防止多字节字符被切错
    noRefs: true,
    sortKeys: false,
    quotingType: '"',
    forceQuotes: false,
    schema: yaml.CORE_SCHEMA,
  });
}

export async function readYaml(p) {
  const text = await readFile(p, 'utf8');
  return parseYaml(text);
}

// 原子写（tmp+rename）：fidelity/state/registry/manifest 等治理关键文件全走本函数，
// 直写在中途被杀/断电时留下截断文件，readYaml 只会报"文件损坏"而非半写状态
// （2026-10-19 审计 P2-6；与下方 fs 注入式 writeYamlFile 同语义）。
export async function writeYaml(p, obj) {
  await mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  try {
    await writeFile(tmp, dumpYaml(obj), 'utf8');
    await rename(tmp, p);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// ---- deterministic subset serializer ---------------------------------------

const INDENT = 2;

function needsQuote(s) {
  if (s === '') return true;
  if (/^\s|\s$/.test(s)) return true;
  if (/^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(s)) return true;
  // ssa 超集：反引号与 `?` 是 YAML 保留/指示符首字符，必须引住
  if (/^[-[[{&*!|>%@`,#?]/.test(s)) return true;
  // 引号字符开头会启动引号标量流——裸写出 `a: "abc`（无闭合）是坏 YAML（round-trip 必炸）
  if (/^["']/.test(s)) return true;
  if (/[\[\]{}]/.test(s)) return true;
  if (s.includes(': ') || s.includes(' #')) return true;
  if (/:(\s|$)/.test(s)) return true;
  if (s.endsWith(':')) return true;
  return false;
}

function quote(s) {
  if (/^[\x20-\x7E]*$/.test(s) && !s.includes("'") && !s.includes('"') && !/\\/.test(s)) {
    return `'${s.replace(/'/g, "''")}'`;
  }
  return JSON.stringify(s);
}

function scalarOut(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object' || x === null)) {
    if (v.length === 0) return '[]';
    return `[${v.map((x) => (typeof x === 'string' ? (needsQuote(x) ? quote(x) : x) : scalarOut(x))).join(', ')}]`;
  }
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const keys = Object.keys(v);
    if (keys.length === 0) return '{}';
    return `{${keys.map((k) => `${k}: ${scalarOut(v[k])}`).join(', ')}}`;
  }
  return needsQuote(v) ? quote(v) : v;
}

function emit(v, indent, out) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(v)) {
    if (v.length === 0) {
      out.push(`${pad}[]`);
      return;
    }
    for (const item of v) {
      if (item === null || typeof item !== 'object') {
        out.push(`${pad}- ${scalarOut(item)}`);
      } else if (Array.isArray(item)) {
        out.push(`${pad}-`);
        emit(item, indent + INDENT, out);
      } else {
        const keys = Object.keys(item);
        let first = true;
        for (const k of keys) {
          const val = item[k];
          const prefix = first ? `${pad}- ` : `${pad}  `;
          if (val !== null && typeof val === 'object' && (Array.isArray(val) ? val.length : Object.keys(val).length)) {
            out.push(`${prefix}${k}:`);
            emit(val, indent + 2 + INDENT, out);
          } else {
            out.push(`${prefix}${k}: ${scalarOut(val)}`);
          }
          first = false;
        }
      }
    }
    return;
  }
  if (typeof v === 'object' && v !== null) {
    const keys = Object.keys(v);
    if (keys.length === 0) {
      out.push(`${pad}{}`);
      return;
    }
    for (const k of keys) {
      const val = v[k];
      if (val !== null && typeof val === 'object' && (Array.isArray(val) ? val.length : Object.keys(val).length)) {
        out.push(`${pad}${k}:`);
        emit(val, indent + INDENT, out);
      } else {
        out.push(`${pad}${k}: ${scalarOut(val)}`);
      }
    }
    return;
  }
  out.push(`${pad}${scalarOut(v)}`);
}

export function stringifyYaml(value) {
  const out = [];
  emit(value, 0, out);
  return out.join('\n') + '\n';
}

// ---- fs 注入式文件读写（DAT 契约，可测性）-----------------------------------

export async function readYamlFile(fsMod, filePath) {
  const { readFile: rf } = fsMod;
  const text = await rf(filePath, 'utf8');
  return parseYaml(text);
}

export async function writeYamlFile(fsMod, filePath, value) {
  const { writeFile: wf, mkdir: mk, rename } = fsMod;
  const p = (await import('path')).default;
  await mk(p.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp';
  await wf(tmp, stringifyYaml(value), 'utf8');
  await rename(tmp, filePath);
}
