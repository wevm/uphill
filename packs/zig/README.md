# Zig

The pack measures Git-tracked Zig source and `build.zig.zon` manifests. Its rules come from the language reference's style guide, TigerBeetle's tidy checks, Ghostty, ZLS, and the standard library. The comment above each metric in `uphill.yaml` names its source. Each source file or manifest is an item.

`zig fmt --check` reports formatting. A lexer reads the rest after it blanks comments and string literals, so a pattern in a comment or a string never counts. The pack skips `zig-cache`, `zig-out`, vendored directories, and untracked files.

## Exemptions

Tests, `build.zig`, and files that declare `pub fn main` may print with `std.debug.print` and use a global allocator. A file counts as a test when its path has a `test` or `tests` directory, and code counts as a test inside a `test` block. `extern` and `export` functions keep their C names. `public-docs` skips test files, whose `pub` declarations serve other tests.

`naming` follows the style guide: camelCase functions and TitleCase types. TigerBeetle names functions in snake_case, so a project that follows it sets `naming: false`. The TigerStyle pack checks snake_case file names, which conflicts with `file-names` for files with top-level fields, so a project that runs both drops one of them.

## Requirements

- **Bun and Git:** Bun runs the script, and Git lists the files. The pack has no dependencies to install.
- **Zig:** Optional. Without `zig` on `PATH`, `formatted` skips.

## Add

The pack contributes to `correctness`, `style`, `architecture`, `documentation`, and `configuration`.

```sh
# Pin the pack to the newest commit of main.
uphill add wevm/uphill/packs/zig@main
```
