// src/core/stages/index.mjs — the stage table: the graph is data, orchestrators are wiring.
// Stage names follow the repo analyzed contract (tools/lib/analyzed-state.mjs);
// S5's enum name is S5-fidelity-review and its tool semantic is the summary layer
// (design §8 stage table); S7 extraction stays off by default.

import * as s0 from './s0-structure-source.mjs';
import * as s1 from './s1-classify.mjs';
import * as s2 from './s2-convert.mjs';
import * as s3 from './s3-split.mjs';
import * as s4 from './s4-images.mjs';
import * as s5 from './s5-summaries.mjs';
import * as s6 from './s6-gate.mjs';

export const STAGE_TABLE = [
  { name: 'S0-structure-source', run: s0.run },
  { name: 'S1-classify', run: s1.run },
  { name: 'S2-convert', run: s2.run },
  { name: 'S3-split', run: s3.run },
  { name: 'S4-images', run: s4.run },
  { name: 'S5-fidelity-review', run: s5.run },
  { name: 'S6-acceptance', run: s6.run },
  { name: 'S7-extract', skip: true, reason: 'extraction stage is disabled by default (run the repo extract flow instead)' },
];
