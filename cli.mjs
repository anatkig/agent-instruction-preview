#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { repository, preview, compare } from './core.mjs';

const help = `instruction-preview preview [--repo DIR] [--path PATH] [--content] [--max-bytes N]
instruction-preview check [--repo DIR] [--path PATH] [--max-bytes N]
instruction-preview diff BASE HEAD [--repo DIR] [--path PATH] [--content] [--max-bytes N]`;

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    repo: { type: 'string', default: '.' }, path: { type: 'string', default: '.' },
    content: { type: 'boolean', default: false }, 'max-bytes': { type: 'string', default: '32768' },
    help: { type: 'boolean', short: 'h' }
  } });
  if (values.help || !positionals.length) {
    console.log(help);
  } else {
    const [command, base, head] = positionals;
    if (!(['preview', 'check'].includes(command) && positionals.length === 1) &&
        !(command === 'diff' && positionals.length === 3)) throw new Error(help);
    if (!/^\d+$/.test(values['max-bytes'])) throw new Error('Invalid byte limit');
    const root = repository(values.repo);
    const options = { maxBytes: Number(values['max-bytes']), content: values.content };
    const result = command === 'diff' ? compare(root, base, head, values.path, options) :
      preview(root, values.path, options);
    console.log(JSON.stringify(result, null, 2));
    if (command === 'check' && result.issues.length) process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
