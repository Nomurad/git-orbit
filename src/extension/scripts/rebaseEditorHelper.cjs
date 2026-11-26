'use strict';

const fs = require('node:fs');
const path = require('node:path');

const targetFile = process.argv[2];
if (!targetFile) {
  process.exit(0);
}

if (process.env.GIT_ORBIT_NOOP_EDITOR === '1') {
  process.exit(0);
}

const statePath = process.env.GIT_ORBIT_REBASE_STATE;
if (!statePath || !fs.existsSync(statePath)) {
  process.exit(0);
}

try {
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const baseName = path.basename(targetFile);

  if (baseName === 'git-rebase-todo') {
    const lines = Array.isArray(state.todoLines) ? state.todoLines : [];
    fs.writeFileSync(targetFile, lines.join('\n') + '\n', 'utf8');
    process.exit(0);
  }

  if (baseName === 'COMMIT_EDITMSG') {
    const queue = Array.isArray(state.messageQueue) ? state.messageQueue : [];
    if (queue.length > 0) {
      const nextMessage = queue.shift();
      state.messageQueue = queue;
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
      if (typeof nextMessage === 'string' && nextMessage.trim().length > 0) {
        fs.writeFileSync(targetFile, nextMessage.trimEnd() + '\n', 'utf8');
      }
    }
    process.exit(0);
  }
} catch (err) {
  process.stderr.write(`git-orbit rebaseEditorHelper error: ${err && err.message ? err.message : String(err)}\n`);
  process.exit(1);
}
