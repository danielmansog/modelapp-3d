import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string): string =>
  readFileSync(resolve(__dirname, '../..', name), 'utf8').replace(/\r\n/g, '\n');

describe('guías del proyecto', () => {
  it('CLAUDE.md y AGENTS.md son idénticos', () => {
    expect(read('AGENTS.md'), 'Copia CLAUDE.md tal cual en AGENTS.md (o al revés)').toBe(read('CLAUDE.md'));
  });
});
