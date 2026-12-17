// Copyright (c) Ray Zhang. Only test fixtures own disposable Desk runtime copies.
import { randomUUID } from 'node:crypto';
import { type BigIntStats, lstatSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashBytes } from '../src/settlement.ts';

type State = 'desk' | 'process-desk' | 'restart-desk';

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

export function createDeskTestRun(prefix: string, binary: string, work = resolve('work')) {
  const digest = hashBytes(readFileSync(binary));
  mkdirSync(work, { recursive: true });
  const root = join(work, prefix + '-' + randomUUID());
  mkdirSync(root); // Exclusive creation. Never adopt an existing evidence tree.
  const owner = lstatSync(root, { bigint: true });
  const keep = process.env.REACH_KEEP_TEST_RUNTIME === '1';
  const released = new Set<State>();

  // Call only after shutdown or the final child exit. A crashed Host may still
  // need the pinned image on restart. Never sweep work or follow runtime.json.
  function releaseRuntime(state: State = 'desk') {
    if (keep || released.has(state)) return;
    released.add(state);
    const directory = join(root, state);
    const runtime = join(directory, 'runtime');
    const images = join(runtime, digest);
    const path = join(images, process.platform === 'win32' ? 'morrow-agent-jsonl.exe' : 'morrow-agent-jsonl');

    function remove(previous?: BigIntStats) {
      let file: BigIntStats | undefined;
      try {
        const current = lstatSync(root, { bigint: true });
        if (!current.isDirectory() || !sameFile(current, owner))
          throw Error('fixture root replaced');
        for (const parent of [directory, runtime, images]) {
          const info = lstatSync(parent, { throwIfNoEntry: false });
          if (!info) return;
          if (!info.isDirectory()) throw Error('unexpected runtime directory or link');
        }
        file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
        if (!file) return;
        if (previous && !sameFile(file, previous)) throw Error('runtime replaced while locked');
        if (!file.isFile() || file.nlink !== 1n || hashBytes(readFileSync(binary)) !== digest ||
            hashBytes(readFileSync(path)) !== digest) throw Error('runtime is linked, changed or no longer reproducible');
        unlinkSync(path);
      } catch (error) {
        // Windows can briefly retain an image lock after the child has exited.
        // Only joined fixtures qualify for a synchronous retry at process exit.
        if (file && !previous && ['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          process.once('exit', () => remove(file));
          return;
        }
        console.warn('Retaining Desk test runtime', path, error);
      }
    }
    remove();
  }

  return { root, releaseRuntime };
}
