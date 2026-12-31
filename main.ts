// Sandbox entrypoint for predicted-options-all-week-01.
// The options race is scored from the predicted.gg window named by
// PREDICTED.json; this program simply copies that file to /output.
// Trading itself runs live from node/bot.mjs outside the sandbox.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json in place for predicted-options-all-week-01');
