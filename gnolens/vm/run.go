package vm

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/gnolang/gno/gnovm/pkg/gnoenv"
	gno "github.com/gnolang/gno/gnovm/pkg/gnolang"
	"github.com/gnolang/gno/gnovm/pkg/test"
	"github.com/gnolang/gno/tm2/pkg/std"
	storetypes "github.com/gnolang/gno/tm2/pkg/store/types"
	"github.com/realmlens/gnolens/trace"
)

// Dependency is another package the traced package imports. Packages are
// loaded into the store before the traced package runs.
type Dependency struct {
	PkgPath string
	Dir     string
}

// Run executes a Gno package with the tracer installed.
//
// The GnoVM exposes a debugger hook, so no VM fork is needed.
func Run(opts Options) (*Result, error) {
	if opts.PkgDir == "" {
		return nil, fmt.Errorf("package directory is required")
	}
	if opts.PkgPath == "" {
		return nil, fmt.Errorf("package path is required (e.g. gno.land/r/demo/execpanic)")
	}
	if opts.TxID == "" {
		return nil, fmt.Errorf("trace id is required")
	}
	if opts.OutDir == "" {
		opts.OutDir = filepath.Join(opts.PkgDir, "realmlens-traces")
	}
	if opts.Stdout == nil {
		opts.Stdout = os.Stdout
	}
	opts.Mode = strings.TrimSpace(opts.Mode)
	switch opts.Mode {
	case "", "main":
		opts.Mode = ""
	case "call":
		opts.Assumptions = callAssumptions(opts)
	default:
		return nil, callError("invalid-mode", "unsupported execution mode %q (supported: main, call)", opts.Mode)
	}

	mpkg, err := readPackage(opts.PkgDir, opts.PkgPath)
	if err != nil {
		return nil, err
	}

	sources := make(map[string]string, len(mpkg.Files))
	for _, f := range mpkg.Files {
		if strings.HasSuffix(f.Name, ".gno") {
			sources[f.Name] = f.Body
		}
	}
	idx, err := BuildSourceIndex(sources)
	if err != nil {
		return nil, fmt.Errorf("index source: %w", err)
	}

	_, gnoStore := test.TestStore(gnoenv.RootDir(), io.Discard, nil)

	// A metered run installs the chain's own gas meter on the machine. The
	// VM then charges real gas for each operation, so every reading is a
	// measurement. Without -meter the machine has no meter, and the trace
	// says so instead of reporting 0 as a cost.
	var gasMeter storetypes.GasMeter
	if opts.Metered {
		if opts.GasLimit > 0 {
			gasMeter = storetypes.NewGasMeter(storetypes.Gas(opts.GasLimit))
		} else {
			gasMeter = storetypes.NewInfiniteGasMeter()
		}
	}

	router := &outputRouter{dst: opts.Stdout}
	m := test.Machine(gnoStore, router, opts.PkgPath, false, gasMeter)

	tracer := newTracer(m, idx, opts)
	router.tracer = tracer
	defer tracer.Finish()

	// Tell the UI where the traced sources live, so /api/trace-code can serve
	// them without any extra environment variable.
	writeSourceManifest(opts)

	// Dependencies run first, untraced. On chain this state already exists;
	// locally it has to be loaded before the import can resolve.
	for _, dep := range opts.Deps {
		depPkg, depErr := readPackage(dep.Dir, dep.PkgPath)
		if depErr != nil {
			return nil, fmt.Errorf("dependency %s: %w", dep.PkgPath, depErr)
		}
		if runErr := runSafely(m, func() { m.RunMemPackage(depPkg, true) }); runErr != nil {
			return nil, fmt.Errorf("dependency %s: %w", dep.PkgPath, runErr)
		}
	}

	if runErr := runSafely(m, func() { m.RunMemPackage(mpkg, true) }); runErr != nil {
		return nil, fmt.Errorf("package init: %w", runErr)
	}

	// A realm needs its own persisted package value before main runs, the
	// same sequence `gno test` uses for realm filetests.
	if strings.HasPrefix(opts.PkgPath, "gno.land/r/") {
		if pv := m.Store.GetPackage(opts.PkgPath, false); pv != nil {
			m.SetActivePackage(pv)
		}
	}

	// Call mode prepares and validates the decoded m_call after package init,
	// before the traced entry runs. Package init keeps the existing default
	// context; the decoded sender, coins and block fields apply to the call.
	var call *callPlan
	if opts.Mode == "call" {
		plan, planErr := prepareCallPlan(m, opts)
		if planErr != nil {
			return nil, planErr
		}
		ctx, send, ctxErr := configureCallContext(m, opts)
		if ctxErr != nil {
			return nil, ctxErr
		}
		plan.ctx = ctx
		plan.send = send
		call = plan
	}

	// The debugger hook is the VM's own per-op callback. Enabling it makes
	// machine.Run call m.Debug() on every operation; the tracer answers with
	// `step` and snapshots the machine at each new source line.
	// Package state before the run: real store reads, used for the diffs. The
	// traced package and every dependency are covered, so a crossed realm shows
	// its own changes.
	statePaths := []string{opts.PkgPath}
	for _, dep := range opts.Deps {
		statePaths = append(statePaths, dep.PkgPath)
	}
	stateBefore := snapshotPackages(m, statePaths)
	tracer.SetCallStateBase(statePaths, stateBefore)

	m.Debugger.Enable(tracer, tracer, idx.File)

	if call != nil {
		if errText := runCallPlan(m, call); errText != "" {
			tracer.RecordError(errText)
		}
	} else {
		func() {
			defer func() {
				if r := recover(); r != nil {
					tracer.RecordError(panicText(m, r))
				}
			}()
			if strings.HasPrefix(opts.PkgPath, "gno.land/r/") {
				m.RunMainMaybeCrossing()
			} else {
				m.RunMain()
			}
		}()
	}

	stateAfter := snapshotPackages(m, statePaths)
	diffs := make([]trace.StateDiff, 0, len(statePaths))
	for _, path := range statePaths {
		changes := diffState(stateBefore[path], stateAfter[path])
		if len(changes) == 0 {
			continue
		}
		diffs = append(diffs, trace.StateDiff{
			Realm:   path,
			Before:  stateBefore[path],
			After:   stateAfter[path],
			Changes: changes,
		})
	}
	tracer.SetStateDiffs(diffs)

	files, ferr := tracer.Finish()
	meta := tracer.buildRunMeta()
	res := &Result{
		Files:    files,
		Err:      tracer.ErrorText(),
		Steps:    tracer.Steps(),
		Sections: tracer.Sections(),
		Metered:  meta.Metered,
		GasUsed:  meta.GasUsed,
		GasLimit: meta.GasLimit,
		Mode:     "main",
	}
	if meta.ExecutionMode == "call" {
		res.Mode = "call"
		res.LocalReproduction = meta.LocalReproduction
		res.Assumptions = append([]string(nil), meta.Assumptions...)
	}
	if meta.HistoricalReplay != nil {
		res.HistoricalReplay = *meta.HistoricalReplay
	}
	if ferr != nil {
		return res, ferr
	}
	return res, nil
}

// readPackage reads a MemPackage and makes sure it has a gnomod, because a
// package without one cannot be saved.
func readPackage(dir, pkgPath string) (*std.MemPackage, error) {
	mpkg, err := gno.ReadMemPackage(dir, pkgPath, gno.MPUserProd)
	if err != nil {
		return nil, fmt.Errorf("read package: %w", err)
	}
	if !hasFile(mpkg, "gnomod.toml") {
		mpkg.Files = append(mpkg.Files, &std.MemFile{
			Name: "gnomod.toml",
			Body: gno.GenGnoModLatest(pkgPath),
		})
	}
	return mpkg, nil
}

func hasFile(mpkg *std.MemPackage, name string) bool {
	for _, f := range mpkg.Files {
		if f.Name == name {
			return true
		}
	}
	return false
}

// runSafely turns a VM panic (type error, bad gnomod, missing import) into an
// error instead of crashing the CLI with a Go stack trace.
func runSafely(m *gno.Machine, fn func()) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%s", panicText(m, r))
		}
	}()
	fn()
	return nil
}

// PanicText formats a Gno panic as one readable line for the debugger.
func PanicText(m *gno.Machine, r any) string {
	return panicText(m, r)
}

// panicText formats a Gno panic as one readable line.
func panicText(m *gno.Machine, r any) (out string) {
	defer func() {
		if recover() != nil {
			out = fmt.Sprint(r)
		}
	}()
	switch v := r.(type) {
	case *gno.TypedValue:
		return v.Sprint(m)
	case gno.UnhandledPanicError:
		return v.Error()
	case error:
		return v.Error()
	default:
		return fmt.Sprint(r)
	}
}

// outputRouter lets the machine exist before the tracer, because the tracer
// needs the machine to read frames.
type outputRouter struct {
	tracer *Tracer
	dst    io.Writer
}

func (r *outputRouter) Write(p []byte) (int, error) {
	if r.tracer != nil {
		r.tracer.recordLog(string(p))
	}
	if r.dst != nil {
		return r.dst.Write(p)
	}
	return len(p), nil
}

// SourceManifestName is the file that maps package paths to their directories.
// The RealmLens web app reads it next to the trace files.
const SourceManifestName = "realmlens-sources.json"

type sourceEntry struct {
	Realm string `json:"realm"`
	Dir   string `json:"dir"`
	// SHA256 maps each direct .gno file name in Dir to its lowercase hex
	// digest. Additive: older manifests and readers do not need it.
	SHA256 map[string]string `json:"sha256,omitempty"`
}

// maxSourceDigestFile bounds one file read for the manifest digest. It is the
// same 512 KiB limit the web source viewer uses.
const maxSourceDigestFile = 512 * 1024

// sourceDigests hashes direct regular .gno files in dir. It skips symlinks and
// files over the cap. An unreadable or empty result is omitted.
func sourceDigests(dir string) map[string]string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	out := make(map[string]string)
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasSuffix(name, ".gno") || entry.Type()&os.ModeSymlink != 0 || !entry.Type().IsRegular() {
			continue
		}
		info, err := entry.Info()
		if err != nil || info.Size() > maxSourceDigestFile {
			continue
		}
		body, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		sum := sha256.Sum256(body)
		out[name] = hex.EncodeToString(sum[:])
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// writeSourceManifest records the absolute directories of the traced package
// and its dependencies. A failure here never stops a trace: the manifest only
// affects source lookup in the UI.
func writeSourceManifest(opts Options) {
	entries := make([]sourceEntry, 0, len(opts.Deps)+1)
	if abs, err := filepath.Abs(opts.PkgDir); err == nil {
		entries = append(entries, sourceEntry{Realm: opts.PkgPath, Dir: abs, SHA256: sourceDigests(abs)})
	}
	for _, dep := range opts.Deps {
		if abs, err := filepath.Abs(dep.Dir); err == nil {
			entries = append(entries, sourceEntry{Realm: dep.PkgPath, Dir: abs, SHA256: sourceDigests(abs)})
		}
	}
	if len(entries) == 0 {
		return
	}
	if err := os.MkdirAll(opts.OutDir, 0o755); err != nil {
		return
	}
	path := filepath.Join(opts.OutDir, SourceManifestName)

	// Several runs share one folder. Keep the entries that are already there,
	// so a trace from an earlier run still finds its source.
	merged := entries
	if raw, err := os.ReadFile(path); err == nil {
		var existing []sourceEntry
		if err := json.Unmarshal(raw, &existing); err == nil {
			seen := make(map[string]bool, len(entries))
			for _, entry := range entries {
				seen[entry.Realm+"\x00"+entry.Dir] = true
			}
			for _, entry := range existing {
				if entry.Realm == "" || entry.Dir == "" {
					continue
				}
				if seen[entry.Realm+"\x00"+entry.Dir] {
					continue
				}
				merged = append(merged, entry)
			}
		}
	}

	data, err := json.MarshalIndent(merged, "", "  ")
	if err != nil {
		return
	}
	_ = os.WriteFile(path, append(data, '\n'), 0o644)
}
