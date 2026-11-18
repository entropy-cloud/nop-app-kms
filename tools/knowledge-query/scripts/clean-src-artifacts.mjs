// Removes build artifacts detected by scripts/verify-no-src-artifacts.mjs.
import { runArtifactCheck } from './lib/src-artifacts.mjs';

await runArtifactCheck({ fix: true });
