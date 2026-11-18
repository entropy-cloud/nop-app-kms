// Build-artifact gate (ported from nop-chaos-flux scripts/verify-no-src-artifacts.mjs).
import { runArtifactCheck } from './lib/src-artifacts.mjs';

await runArtifactCheck({ fix: false });
