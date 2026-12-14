# Trace format and schema evolution

One run writes its files into one directory. Every file name starts with the
trace id, so a directory can hold many runs.

| Kind | Name | Content |
| --- | --- | --- |
| trace | `<tx>_<ix>_<pkg>_<depth>.json` | Node tree: instruction, step, children |
| error | `<tx>_<ix>_<pkg>_error.json` | Locals of the failing frame |
| ops | `<tx>_<ix>_<pkg>_ops.json` | Operation record (with `-ops`) |
| diff | `<tx>_<ix>_<pkg>_diff.json` | Package state before and after |
| manifest | `realmlens-manifest.json` | Format version and one SHA-256 per file |

`<pkg>` is the package path with `/` replaced by `~` and `_` by `-`.

## Versions

| Version | Change | Backward compatible |
| --- | --- | --- |
| 1 | Node tree, error dump | — |
| 2 | Adds the operation record, the state diff and the manifest. Tree and error schemas are unchanged. | Yes. A directory without a manifest or the new kinds still loads. |

The reader in `src/lib/gno/trace-store.ts` ignores unknown file kinds and
records a warning only when a file claims a known kind and then fails its
schema check.

## Integrity

The manifest lists every file of a run with its SHA-256 digest. The reader
recomputes each digest.

- A missing manifest is not an error. Traces captured before version 2 have
  none; they load and report `manifest: false`.
- A digest mismatch is reported as a warning and shown on the page. A file that
  changed after capture is not silently trusted.

## Adding a kind

1. Pick a suffix that does not end in a number, so the tree parser does not
   claim it.
2. Add the suffix to `parseTraceFileName` and to `kindOf` in the Go writer.
3. Add a schema check in the reader and a test for a damaged file.
4. Bump `FormatVersion` only when an existing schema changes shape. A new kind
   is additive and does not need a bump.
5. Record the change in the table above.
