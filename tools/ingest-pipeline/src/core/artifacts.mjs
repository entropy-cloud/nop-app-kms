// src/core/artifacts.mjs — workitems/ and decisions/ writers (AI-judgment audit trail).

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { writeYamlFile } from '../config.mjs';

export async function writeWorkitem(outDir, id, obj) {
  const dir = path.join(outDir, 'workitems');
  await mkdir(dir, { recursive: true });
  await writeYamlFile(path.join(dir, `${id}.yaml`), { id, ...obj });
  return path.join('workitems', `${id}.yaml`);
}

export async function writeDecision(outDir, id, obj) {
  const dir = path.join(outDir, 'decisions');
  await mkdir(dir, { recursive: true });
  await writeYamlFile(path.join(dir, `${id}.yaml`), { id, ...obj });
  return path.join('decisions', `${id}.yaml`);
}

export async function readWorkitems(outDir) {
  const { readdir } = await import('node:fs/promises');
  const dir = path.join(outDir, 'workitems');
  try {
    return (await readdir(dir)).filter((f) => f.endsWith('.yaml'));
  } catch {
    return [];
  }
}
