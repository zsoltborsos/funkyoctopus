/**
 * What a new project starts with (T14): enough for Helmraiser to run on it and
 * for an agent to find where work is recorded. Nothing about the stack, which
 * is not known yet.
 */
export function projectFiles(name: string, now: Date): [file: string, text: string][] {
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  return [
    ['.gitignore', '.helmraiser/\n'],
    ['README.md', `# ${name}\n`],
    [
      'AGENTS.md',
      `# ${name}: agent instructions

Read [CURRENT_STATE.md](CURRENT_STATE.md) and [TASKS.md](TASKS.md) before starting work, and
update them in the commit that lands it.

- \`CURRENT_STATE.md\` says what is true now, with dates. It is not a diary.
- \`TASKS.md\` holds current work only. Delete a task in the commit that finishes it.

## Gates

None yet. List the test, lint and build commands here once the project has them.
`,
    ],
    // Claude Code reads CLAUDE.md, not AGENTS.md.
    ['CLAUDE.md', '@AGENTS.md\n'],
    [
      'CURRENT_STATE.md',
      `# ${name} — Current State
<!-- state-files: 1 -->
As of: ${today}

## Summary
New project: nothing is built yet.
`,
    ],
    [
      'TASKS.md',
      `# ${name} — Tasks
<!-- state-files: 1 -->
Next free ID: T-1

Only current work. Delete a task in the commit that finishes it. Each task has a \`Status\`
(\`next\`, \`doing\`, \`blocked\` or \`waiting\`), an \`Updated\` date, its evidence and its acceptance.
`,
    ],
  ];
}
