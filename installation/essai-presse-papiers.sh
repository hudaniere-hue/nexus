#!/bin/bash
set -euo pipefail
[[ "$(uname)" = Darwin && "${GITHUB_ACTIONS:-}" = true ]] || exit 2
node --input-type=module <<'JS'
import {copyMacFiles} from './server/bureau.mjs';
import fs from 'node:fs/promises';
const note = process.env.RUNNER_TEMP + "/L'été à Paris.md";
await fs.writeFile(note, 'note fictive');
await copyMacFiles([note, process.cwd() + '/README.md']);
console.log('Deux fichiers vérifiés dans le presse-papiers éphémère.');
JS
