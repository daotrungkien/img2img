import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  readdir,
  rm,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { main } from '../src/cli.js';
import { resolveJobs, runConcurrent } from '../src/jobs.js';
import { setImmediate } from 'node:timers/promises';

sharp.cache(false);

const silent = { log() {}, error() {} };
async function fixture(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'img2img-test-'));
  t.after(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  );
  return dir;
}
async function image(file: string): Promise<void> {
  await sharp({
    create: { width: 4, height: 3, channels: 4, background: '#ff000080' },
  }).toFile(file);
}

test('all six conversions produce readable images', async (t) => {
  const dir = await fixture(t);
  for (const source of ['webp', 'jpg', 'png']) {
    const input = path.join(dir, `source.${source}`);
    await image(input);
    for (const target of ['webp', 'jpg', 'png'].filter((x) => x !== source)) {
      const output = path.join(dir, `${source}-${target}`);
      assert.equal(
        await main([`${source}2${target}`, input, '-o', output], silent),
        0,
      );
      const meta = await sharp(
        path.join(output, `source.${target}`),
      ).metadata();
      assert.equal(meta.format, target === 'jpg' ? 'jpeg' : target);
      assert.equal(meta.width, 4);
      if (target === 'jpg') assert.equal(meta.hasAlpha, false);
    }
  }
});

test('recursive scan, extension aliases, duplicate inputs and overwrite', async (t) => {
  const dir = await fixture(t);
  const input = path.join(dir, 'input');
  const output = path.join(dir, 'output');
  await mkdir(path.join(input, 'nested'), { recursive: true });
  await image(path.join(input, 'a.JPG'));
  await image(path.join(input, 'nested', 'b.jpeg'));
  assert.equal(await main(['jpeg2png', input, '-o', output], silent), 0);
  assert.deepEqual(await readdir(output), ['a.png']);
  assert.equal(
    await main(['jpg2png', input, input, '-r', '-o', output], silent),
    0,
  );
  assert.equal(
    (await sharp(path.join(output, 'nested', 'b.png')).metadata()).format,
    'png',
  );
  const dest = path.join(output, 'a.png');
  await writeFile(dest, 'existing');
  await main(['jpg2png', input, '-o', output], silent);
  assert.equal(await readFile(dest, 'utf8'), 'existing');
  assert.equal(await main(['jpg2png', input, '-o', output, '-f'], silent), 0);
  assert.equal((await sharp(dest).metadata()).format, 'png');
});

test('multiple files, collisions and corrupt images return useful status', async (t) => {
  const dir = await fixture(t);
  await mkdir(path.join(dir, 'other'));
  const first = path.join(dir, 'a.png');
  const second = path.join(dir, 'other', 'a.png');
  const broken = path.join(dir, 'bad.png');
  await image(first);
  await image(second);
  await writeFile(broken, 'invalid');
  assert.equal(
    await main(
      ['png2webp', first, second, broken, '-o', path.join(dir, 'out')],
      silent,
    ),
    1,
  );
  assert.equal(
    (await sharp(path.join(dir, 'out', 'a.webp')).metadata()).format,
    'webp',
  );
  assert.deepEqual(
    (await readdir(path.join(dir, 'out'))).filter((x) => x.endsWith('.tmp')),
    [],
  );
});

test('executable defaults output to cwd and handles spaces', async (t) => {
  const dir = await fixture(t);
  const input = path.join(dir, 'a photo.png');
  await image(input);
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('../bin/img2img.js', import.meta.url)),
      'png2jpg',
      input,
    ],
    { cwd: dir, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    (await sharp(path.join(dir, 'a photo.jpg')).metadata()).format,
    'jpeg',
  );
});

test('validation, empty directories, help and version', async (t) => {
  const dir = await fixture(t);
  for (const args of [
    [],
    ['png2png', dir],
    ['png2jpg'],
    ['png2jpg', dir, '-q', '0'],
    ['png2jpg', dir],
    ['png2jpg', path.join(dir, 'missing')],
    ['--unknown'],
  ]) {
    assert.equal(await main(args, silent), 1);
  }
  assert.equal(await main(['--help'], silent), 0);
  assert.equal(await main(['--version'], silent), 0);
});

test('job counts accept 1-10 and auto, with a ten-job cap', () => {
  for (let count = 1; count <= 10; count++) {
    assert.equal(resolveJobs(String(count)), count);
  }
  assert.equal(resolveJobs('auto', 1), 1);
  assert.equal(resolveJobs('auto', 4), 4);
  assert.equal(resolveJobs('auto', 64), 10);
  for (const value of ['0', '11', '-1', '1.5', 'NaN', '', 'AUTO', '2x']) {
    assert.throws(() => resolveJobs(value), /Jobs must/);
  }
});

test('worker pool overlaps jobs without exceeding the requested limit', async () => {
  for (const limit of [1, 3, 10]) {
    let active = 0;
    let peak = 0;
    const completed: number[] = [];
    const jobs = Array.from({ length: 12 }, (_, index) => index);

    await runConcurrent(jobs, limit, async (job) => {
      active++;
      peak = Math.max(peak, active);
      await setImmediate();
      completed.push(job);
      active--;
    });

    assert.equal(peak, limit);
    assert.equal(active, 0);
    assert.deepEqual(
      completed.sort((a, b) => a - b),
      jobs,
    );
  }
});

test('parallel conversion preserves skips, collision checks and error recovery', async (t) => {
  const dir = await fixture(t);
  const input = path.join(dir, 'input');
  const output = path.join(dir, 'output');
  await mkdir(path.join(input, 'nested'), { recursive: true });
  await mkdir(output);
  await image(path.join(input, 'a.png'));
  await image(path.join(input, 'b.png'));
  await image(path.join(input, 'nested', 'c.png'));
  await writeFile(path.join(input, 'bad.png'), 'invalid');
  await writeFile(path.join(output, 'a.webp'), 'existing');
  const messages: string[] = [];
  const logger = {
    log: (message: string) => messages.push(message),
    error() {},
  };

  assert.equal(
    await main(['png2webp', input, '-r', '-j', '10', '-o', output], logger),
    1,
  );
  assert.equal(await readFile(path.join(output, 'a.webp'), 'utf8'), 'existing');
  assert.equal(
    (await sharp(path.join(output, 'b.webp')).metadata()).format,
    'webp',
  );
  assert.equal(
    (await sharp(path.join(output, 'nested', 'c.webp')).metadata()).format,
    'webp',
  );
  assert.equal(messages.at(-1), 'Converted: 2, skipped: 1, failed: 1');
  assert.deepEqual(
    (await readdir(output)).filter((name) => name.endsWith('.tmp')),
    [],
  );

  const collision = path.join(dir, 'a.png');
  await image(collision);
  assert.equal(
    await main(
      [
        'png2webp',
        path.join(input, 'a.png'),
        collision,
        '-j',
        'auto',
        '-f',
        '-o',
        output,
      ],
      silent,
    ),
    1,
  );
  assert.equal(
    (await sharp(path.join(output, 'a.webp')).metadata()).format,
    'webp',
  );
});

test('CLI validates job counts before writing output', async (t) => {
  const dir = await fixture(t);
  const input = path.join(dir, 'source.png');
  await image(input);
  for (const count of ['0', '11', '-2', '1.5', 'invalid']) {
    const errors: string[] = [];
    const logger = {
      log() {},
      error: (message: string) => errors.push(message),
    };
    assert.equal(
      await main(['png2jpg', input, `--jobs=${count}`, '-o', dir], logger),
      1,
    );
    assert.match(errors[0], /Jobs must/);
  }
  assert.deepEqual(await readdir(dir), ['source.png']);
  assert.equal(
    await main(['png2jpg', input, '--jobs', 'auto', '-o', dir], silent),
    0,
  );
});

test('all modes convert mixed supported formats and skip target-format inputs', async (t) => {
  const dir = await fixture(t);
  for (const target of ['png', 'webp', 'jpg']) {
    const input = path.join(dir, target, 'input');
    const output = path.join(dir, target, 'output');
    await mkdir(path.join(input, 'nested'), { recursive: true });
    for (const source of ['png', 'webp', 'jpg']) {
      await image(path.join(input, 'nested', `source-${source}.${source}`));
    }
    await writeFile(path.join(input, 'notes.txt'), 'ignored');
    const messages: string[] = [];
    const logger = {
      log: (message: string) => messages.push(message),
      error() {},
    };
    assert.equal(
      await main(
        [`all2${target}`, input, '-r', '-j', 'auto', '-o', output],
        logger,
      ),
      0,
    );
    assert.equal(messages.at(-1), 'Converted: 2, skipped: 1, failed: 0');
    const files = await readdir(path.join(output, 'nested'));
    assert.equal(files.length, 2);
    for (const file of files) {
      assert.equal(
        (await sharp(path.join(output, 'nested', file)).metadata()).format,
        target === 'jpg' ? 'jpeg' : target,
      );
    }
  }
});

test('all modes accept multiple explicit files, aliases and uppercase extensions', async (t) => {
  const dir = await fixture(t);
  const first = path.join(dir, 'first.PNG');
  const second = path.join(dir, 'second.WEBP');
  await image(first);
  await image(second);
  const output = path.join(dir, 'output');
  assert.equal(
    await main(['ALL2JPEG', first, second, '-j', '2', '-o', output], silent),
    0,
  );
  assert.deepEqual(await readdir(output), ['first.jpg', 'second.jpg']);
  for (const file of ['first.jpg', 'second.jpg']) {
    assert.equal(
      (await sharp(path.join(output, file)).metadata()).format,
      'jpeg',
    );
  }
});

test('all modes skip target files without copying or overwriting them', async (t) => {
  const dir = await fixture(t);
  const input = path.join(dir, 'keep.JPEG');
  await image(input);
  const original = await readFile(input);
  const messages: string[] = [];
  const logger = {
    log: (message: string) => messages.push(message),
    error() {},
  };
  assert.equal(
    await main(
      ['all2jpg', input, input, '-f', '-o', path.join(dir, 'output')],
      logger,
    ),
    0,
  );
  assert.deepEqual(await readFile(input), original);
  assert.deepEqual(await readdir(dir), ['keep.JPEG']);
  assert.equal(messages.at(-1), 'Converted: 0, skipped: 1, failed: 0');
});

test('all modes report collisions, unsupported files and corrupt files while continuing', async (t) => {
  const dir = await fixture(t);
  const first = path.join(dir, 'same.jpg');
  const collision = path.join(dir, 'same.webp');
  const broken = path.join(dir, 'broken.jpg');
  const unsupported = path.join(dir, 'notes.txt');
  const valid = path.join(dir, 'valid.webp');
  await image(first);
  await image(collision);
  await image(valid);
  await writeFile(broken, 'invalid image');
  await writeFile(unsupported, 'not an image');
  const output = path.join(dir, 'output');
  const messages: string[] = [];
  const logger = {
    log: (message: string) => messages.push(message),
    error() {},
  };
  assert.equal(
    await main(
      [
        'all2png',
        first,
        collision,
        broken,
        unsupported,
        valid,
        '-j',
        '10',
        '-o',
        output,
      ],
      logger,
    ),
    1,
  );
  assert.equal(messages.at(-1), 'Converted: 2, skipped: 0, failed: 3');
  assert.deepEqual(await readdir(output), ['same.png', 'valid.png']);
  assert.equal(
    (await sharp(path.join(output, 'same.png')).metadata()).format,
    'png',
  );
  assert.equal(
    (await sharp(path.join(output, 'valid.png')).metadata()).format,
    'png',
  );
});
