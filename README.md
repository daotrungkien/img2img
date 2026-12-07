# img2img

A command-line tool for converting images between **WEBP, JPG/JPEG, and PNG**.
Requires Node.js 22 or later.

## Installation and usage

Install globally or run directly with npx:

```sh
npm install -g img2img
img2img webp2png photo.webp

npx img2img webp2png photo.webp
```

For local development, run these commands from the project directory:

```sh
npm ci
npm run build
node dist/bin/img2img.js --help
npm link
img2img --version
```

## Examples

```sh
# Convert one file; save to the current working directory
img2img webp2png photo.webp

# Convert multiple files; quote paths containing spaces
img2img png2jpg a.png "my photo.png" -o ./converted

# Convert images in a directory without scanning subdirectories
img2img jpg2webp ./photos --output ./converted

# Scan recursively and preserve paths relative to the input directory
img2img webp2jpg ./photos --recursive -o ./converted

# Combine multiple files and directories
img2img png2webp a.png ./photos ./screenshots -r -o ./converted

# Set JPEG/WebP quality and the background when converting transparent images to JPEG
img2img png2jpg logo.png -q 90 --background "#ffffff"

# Convert up to four images at a time
img2img png2webp ./photos -r -j 4 -o ./converted

# Choose concurrency from the available processor count, capped at ten
img2img jpg2webp ./photos -r --jobs auto -o ./converted

# Allow existing output files to be replaced
img2img webp2png photo.webp -o ./converted --overwrite
```

Supported modes: `webp2png`, `webp2jpg`, `png2webp`, `png2jpg`, `jpg2webp`, `jpg2png`,
`all2png`, `all2webp`, and `all2jpg`.
`jpeg` is an alias for `jpg`. File extensions are case-insensitive.

| Option | Description |
| --- | --- |
| `-o, --output <dir>` | Output directory; defaults to the current working directory |
| `-r, --recursive` | Include subdirectories |
| `-j, --jobs <1-10\|auto>` | Concurrent conversions; defaults to 1. `auto` uses the available processor count, capped at 10 |
| `-q, --quality <1-100>` | JPEG/WebP quality; defaults to 80. PNG uses lossless compression |
| `--background <color>` | Background for JPEG output when the input has transparency; defaults to white |
| `-f, --overwrite` | Replace existing output files |
| `-h, --help` | Show help |
| `-v, --version` | Show the version |

The output directory is created automatically. Source files are preserved.
Existing output files are skipped unless `--overwrite` is specified.
Files whose extensions do not match the selected source format are skipped during
directory scans; passing such a file directly produces an error. In `all2*` modes,
WebP, JPEG, and PNG inputs are accepted, and images already in the target format
are skipped.
Symbolic links inside scanned directories are not followed. Duplicate source
paths are processed only once.

If multiple sources map to the same output path, the first source is processed
and conflicting sources produce errors, even with `--overwrite`.
Multiple input directories are merged into the output directory without adding
their root directory names.

Images are automatically rotated according to EXIF orientation, and metadata is
removed. Only the first frame of animated images is converted. JPEG does not
support transparency, so transparent areas are filled with the selected background
color. JPEG/WebP output uses lossy compression by default.

The CLI does not expand wildcard patterns itself; pass multiple paths or a
directory instead. Use `--` before paths beginning with `-`.

Exit codes: `0` on completion, including when existing output files are skipped;
`1` if an error occurs or no matching images are found. If one image fails,
processing continues with the remaining images.

## Convert mixed image formats

Use an `all2*` mode to convert mixed WebP, JPEG, and PNG inputs in one command:

| Mode | Converted source formats | Skipped source format |
| --- | --- | --- |
| `all2png` | WebP, JPG/JPEG | PNG |
| `all2webp` | PNG, JPG/JPEG | WebP |
| `all2jpg` | PNG, WebP | JPG/JPEG |

`all2jpeg` is also accepted as an alias for `all2jpg`. These modes support the
same file, directory, recursion, output, quality, and concurrency options.

```sh
img2img all2png photo.webp portrait.jpg -o ./converted
img2img all2webp ./photos -r --jobs auto -o ./converted
img2img all2jpg ./photos -r -q 90 --background "#ffffff" -o ./converted
```

"All" refers to the supported input formats: WebP, JPG/JPEG, and PNG. Other file
types are ignored during directory scans and produce an error when passed as
explicit file arguments. Detection uses case-insensitive file extensions.
Images already in the target format are counted as skipped and are not copied or
re-encoded, even with `--overwrite`. A batch containing only such images succeeds.

Output name collisions follow the same rules as other modes. For example,
`photo.jpg` and `photo.webp` both map to `photo.png` in `all2png`: the first
source is processed and the conflicting source is reported as an error.

## Parallel conversion

Use `-j, --jobs` to control how many images can be converted at the same time:

```sh
# Process images sequentially (the default)
img2img png2webp ./photos -r --jobs 1 -o ./converted

# Run up to four conversions concurrently
img2img png2webp ./photos -r -j 4 -o ./converted

# Select concurrency automatically
img2img png2webp ./photos -r --jobs auto -o ./converted
```

The accepted values are integers from **1 to 10**, or the lowercase value
**`auto`**. Other values are rejected before any output files are written.
Omitting the option is equivalent to `--jobs 1`.

`auto` uses the processor count available to the process, with a minimum of one
and a maximum of ten. For example, four available processors select four jobs;
sixteen available processors select ten jobs. If fewer images are queued, only
that many conversions are started.

Higher concurrency can increase memory usage and does not always improve speed.
Sharp also uses internal parallelism, so the jobs setting limits simultaneous
image conversions rather than the total number of operating-system threads.

Output collisions are checked before conversion starts. Existing output files
are still skipped unless `--overwrite` is given, and a failed conversion does
not stop the remaining jobs. Progress messages appear in completion order; the
final summary is printed after all jobs and temporary-file cleanup finish.

## Development

Source code and tests are written in TypeScript with strict type checking.
The build compiles the CLI to JavaScript in `dist/`. Installed packages run the
compiled JavaScript and do not require TypeScript at runtime.

```sh
npm run build       # Compile the CLI
npm run typecheck   # Check source and test types without emitting files
npm test            # Compile and run the tests
npm start -- --help # Run the compiled CLI
```

`npm ci` and `npm link` build the CLI automatically. After editing the source,
run `npm run build` to update the linked command. Compiled tests are written to
`.test-dist/`. Both build directories are excluded from Git.

## Dependencies

Image processing is powered by [sharp](https://sharp.pixelplumbing.com/api-output/).

## License

MIT
