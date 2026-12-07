import { parseArgs } from 'node:util';
import {
  readFile,
  readdir,
  stat,
  realpath,
  mkdir,
  copyFile,
  unlink,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { resolveJobs, runConcurrent } from './jobs.js';

const normalize = (value: string) =>
  value.toLowerCase().replace(/^jpeg$/, 'jpg');
const formatOf = (file: string) => normalize(path.extname(file).slice(1));
const supportedFormats = new Set(['webp', 'jpg', 'png']);
const help = `Usage: img2img <mode> <file-or-directory...> [options]

Modes: webp2png, webp2jpg, png2webp, png2jpg, jpg2webp, jpg2png
       all2png, all2webp, all2jpg
       jpeg is accepted as an alias for jpg.
       all converts other supported formats (WebP, JPEG, PNG), skipping the target.

Options:
  -o, --output <directory>  Output directory (default: current directory)
  -r, --recursive           Include subdirectories; preserve relative paths
  -j, --jobs <1-10|auto>   Concurrent conversions (default: 1; auto capped at 10)
  -q, --quality <1-100>     JPEG/WebP quality (default: 80)
      --background <color> JPEG transparency background (default: #ffffff)
  -f, --overwrite          Replace existing output files
  -h, --help               Show help
  -v, --version            Show version

Examples:
  img2img webp2png photo.webp
  img2img png2jpg a.png b.png -o converted
  img2img jpg2webp ./photos -r -o ./converted
  img2img all2png ./photos -r --jobs auto -o ./converted

Use -- before paths beginning with a dash. Quote paths containing spaces.
Existing files are skipped unless --overwrite is given. Source files are kept.
Animated images are converted using their first frame.
`;

interface ConversionJob {
  file: string;
  dest: string;
}

type Logger = Pick<Console, 'log' | 'error'>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

export async function main(
  args: string[],
  io: Logger = console,
): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        output: { type: 'string', short: 'o' },
        recursive: { type: 'boolean', short: 'r' },
        jobs: { type: 'string', short: 'j', default: '1' },
        quality: { type: 'string', short: 'q', default: '80' },
        background: { type: 'string', default: '#ffffff' },
        overwrite: { type: 'boolean', short: 'f' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });

    if (values.help) {
      io.log(help);
      return 0;
    }

    if (values.version) {
      io.log(
        JSON.parse(
          await readFile(
            new URL('../../package.json', import.meta.url),
            'utf8',
          ),
        ).version,
      );
      return 0;
    }

    const [mode, ...inputs] = positionals;
    const match = /^(all|webp|png|jpe?g)2(webp|png|jpe?g)$/i.exec(mode ?? '');
    if (!match || normalize(match[1]) === normalize(match[2]))
      throw new Error(
        'Choose a conversion mode, e.g. webp2png. Run img2img --help.',
      );
    if (!inputs.length)
      throw new Error('Provide at least one file or directory.');
    if (
      !/^\d+$/.test(values.quality) ||
      +values.quality < 1 ||
      +values.quality > 100
    )
      throw new Error('Quality must be an integer from 1 to 100.');

    const concurrency = resolveJobs(values.jobs);
    const source = normalize(match[1]);
    const target = normalize(match[2]);
    const output = path.resolve(values.output ?? '.');
    const jobs: ConversionJob[] = [];
    const seen = new Set<string>();
    const destinations = new Set<string>();
    const skippedTargets = new Set<string>();
    let errors = 0;
    let skipped = 0;
    let converted = 0;

    const report = (file: string, error: unknown) => {
      errors++;
      io.error(`ERROR ${file}: ${errorMessage(error)}`);
    };

    async function add(file: string, relative: string): Promise<void> {
      const format = formatOf(file);
      if (source === 'all') {
        if (!supportedFormats.has(format)) return;
        if (format === target) {
          const canonical = await realpath(file);
          if (!skippedTargets.has(canonical)) {
            skippedTargets.add(canonical);
            skipped++;
            io.log(`SKIP ${file} (already ${target})`);
          }
          return;
        }
      } else if (format !== source) {
        return;
      }

      const canonical = await realpath(file);
      if (seen.has(canonical)) return;
      seen.add(canonical);

      const parsed = path.parse(relative);
      const dest = path.join(output, parsed.dir, `${parsed.name}.${target}`);
      const key = process.platform === 'win32' ? dest.toLowerCase() : dest;

      if (destinations.has(key)) {
        report(file, new Error(`Output collision: ${dest}`));
        return;
      }
      destinations.add(key);

      jobs.push({ file, dest });
    }

    async function walk(root: string, directory = root): Promise<void> {
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory() && values.recursive) await walk(root, file);
        else if (entry.isFile()) await add(file, path.relative(root, file));
      }
    }

    // Collect the entire input set before creating output files.
    for (const input of inputs) {
      try {
        const file = path.resolve(input);
        const info = await stat(file);
        if (info.isDirectory()) await walk(file);
        else if (info.isFile()) {
          if (source === 'all') {
            if (!supportedFormats.has(formatOf(file))) {
              throw new Error('Expected a WebP, JPEG, or PNG image.');
            }
          } else if (formatOf(file) !== source) {
            throw new Error(`Expected a ${source} image.`);
          }
          await add(file, path.basename(file));
        } else throw new Error('Not a regular file or directory.');
      } catch (error) {
        report(input, error);
      }
    }

    if (!jobs.length && !errors && !skipped) {
      io.error(
        source === 'all'
          ? 'No supported images found.'
          : `No ${source} images found.`,
      );
      return 1;
    }

    await runConcurrent(jobs, concurrency, async ({ file, dest }) => {
      let temporary: string | undefined;
      try {
        // Do not replace any source, including aliases through symbolic links.
        try {
          if (seen.has(await realpath(dest)))
            throw new Error(`Output is an input file: ${dest}`);
          if (!values.overwrite) {
            skipped++;
            io.log(`SKIP ${dest}`);
            return;
          }
        } catch (error) {
          if (!hasErrorCode(error, 'ENOENT')) throw error;
        }

        await mkdir(path.dirname(dest), { recursive: true });

        temporary = path.join(
          path.dirname(dest),
          `.img2img-${randomUUID()}.tmp`,
        );

        let image = sharp(file).rotate();

        if (target === 'jpg')
          image = image
            .flatten({ background: values.background })
            .jpeg({ quality: +values.quality });
        else if (target === 'webp')
          image = image.webp({ quality: +values.quality });
        else image = image.png();

        await image.toFile(temporary);

        try {
          await copyFile(
            temporary,
            dest,
            values.overwrite ? 0 : constants.COPYFILE_EXCL,
          );
          converted++;
          io.log(`OK ${file} -> ${dest}`);
        } catch (error) {
          if (hasErrorCode(error, 'EEXIST') && !values.overwrite) {
            skipped++;
            io.log(`SKIP ${dest}`);
          } else throw error;
        }
      } catch (error) {
        report(file, error);
      } finally {
        if (temporary) await unlink(temporary).catch(() => {});
      }
    });

    io.log(`Converted: ${converted}, skipped: ${skipped}, failed: ${errors}`);
    return errors ? 1 : 0;
  } catch (error) {
    io.error(`ERROR: ${errorMessage(error)}`);
    return 1;
  }
}
