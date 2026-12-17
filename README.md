# Agent Instruction Preview

Inspect repository instructions for a path before changing code. The local CLI follows the repository portion of the Codex AGENTS.md convention. It requires Node.js 26 and Git. No network or model calls are made.

## Run

From this directory

~~~powershell
node cli.mjs preview --repo C:\path\to\repo --path src/example.ts
node cli.mjs preview --repo C:\path\to\repo --path src --content
node cli.mjs check --repo C:\path\to\repo --path src
node cli.mjs diff HEAD~1 HEAD --repo C:\path\to\repo --path src/example.ts
node --test core.test.mjs
~~~

Paths are relative to the Git root. Preview reads the working tree. Diff reads two committed revisions and reports added, removed and changed instruction files along with new and resolved reference issues. Output is JSON. Check exits with code 1 for broken references. Invalid arguments and Git failures exit with code 2.

## Scope

The resolver walks from the Git root to the selected directory. In each directory it prefers a nonempty AGENTS.override.md, then AGENTS.md. The default combined content budget is 32 KiB and can be changed with --max-bytes. The report lists discovered files even after the budget is exhausted and marks truncated content. Reference checks inspect the complete discovered files.

Inline Markdown links to local files and directories are checked relative to the instruction file. External links, fragment-only links and bare paths are ignored. Symlinks and submodules are reported as unsupported. Global instructions, configurable fallback filenames and client-specific behavior are outside this preview. The report cannot determine whether a model follows an instruction.

Use --content only when it is safe to print repository instructions. The tool never modifies the target repository.
