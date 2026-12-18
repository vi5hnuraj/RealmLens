// Command gnolens executes a Gno package with the RealmLens tracer installed
// and writes trace files under <pkg>/realmlens-traces/.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/realmlens/gnolens/trace"
	"github.com/realmlens/gnolens/vm"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "diff" {
		diffCommand(os.Args[2:])
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "analyze" {
		if err := analyzeCommand(os.Args[2:], os.Stdout); err != nil {
			fail(err)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "debug-daemon" {
		if err := debugDaemonCommand(os.Args[2:]); err != nil {
			fail(err)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "reconstruct" {
		runReconstructMain()
		return
	}

	pkgDir := flag.String("pkg", ".", "Gno package directory")
	pkgPath := flag.String("pkgpath", "", "Gno package path (default: gno.land/r/demo/<dir>)")
	txID := flag.String("tx", "local", "trace id used in file names (default: local)")
	outDir := flag.String("out", "", "output directory (default: <pkg>/realmlens-traces)")
	instruction := flag.Int("instruction", 0, "message index (0-255)")
	locals := flag.Bool("locals", true, "record the current frame's local variables")
	maxSteps := flag.Int("max-steps", 100000, "step budget")
	ops := flag.Bool("ops", false, "record every VM operation (opcode, line, stack, gas)")
	meter := flag.Bool("meter", false, "install a real gas meter, so gas readings are measured")
	gasLimit := flag.Int64("gas-limit", 0, "gas limit for -meter (0 means no limit)")
	callStates := flag.Bool("callstates", false, "record package state at every call boundary")
	var deps depList
	flag.Var(&deps, "dep", "dependency as pkgpath=dir (repeatable)")
	flag.Parse()

	path := *pkgPath
	if path == "" {
		abs, err := filepath.Abs(*pkgDir)
		if err != nil {
			fail(err)
		}
		base := filepath.Base(abs)
		if base == "." || base == string(filepath.Separator) {
			fail(fmt.Errorf("cannot derive a package path from %q; pass -pkgpath", *pkgDir))
		}
		path = "gno.land/r/demo/" + strings.ReplaceAll(base, "-", "_")
	}
	if *instruction < 0 || *instruction > 255 {
		fail(fmt.Errorf("-instruction must be in 0..255"))
	}

	res, err := vm.Run(vm.Options{
		PkgDir:      *pkgDir,
		PkgPath:     path,
		TxID:        *txID,
		OutDir:      *outDir,
		Instruction: uint8(*instruction),
		Locals:      *locals,
		MaxSteps:    *maxSteps,
		Ops:         *ops,
		Metered:     *meter,
		GasLimit:    *gasLimit,
		CallStates:  *callStates,
		Stdout:      os.Stdout,
		Deps:        deps,
	})
	if res != nil {
		report := map[string]any{
			"package":   path,
			"traceId":   *txID,
			"files":     res.Files,
			"steps":     res.Steps,
			"sections":  res.Sections,
			"panic":     res.Err,
			"exitError": nil,
		}
		if err != nil {
			report["exitError"] = err.Error()
		}
		report["metered"] = res.Metered
		report["gasUsed"] = res.GasUsed
		report["gasLimit"] = res.GasLimit
		body, _ := json.MarshalIndent(report, "", "  ")
		fmt.Println(string(body))
		os.Exit(0)
	}
	fail(err)
}

// diffCommand compares two recorded executions in one trace directory.
//
// Operation records and state diffs are read from disk; nothing is re-run, so
// the comparison describes exactly what was captured.
func diffCommand(args []string) {
	fs := flag.NewFlagSet("diff", flag.ExitOnError)
	dir := fs.String("dir", "realmlens-traces", "trace directory")
	_ = fs.Parse(args)
	rest := fs.Args()
	if len(rest) != 2 {
		fail(fmt.Errorf("usage: gnolens diff [-dir DIR] <traceA> <traceB>"))
	}

	aOps, err := loadRunOps(*dir, rest[0])
	if err != nil {
		fail(err)
	}
	bOps, err := loadRunOps(*dir, rest[1])
	if err != nil {
		fail(err)
	}

	report := trace.CompareOps(aOps, bOps)
	report.A = rest[0]
	report.B = rest[1]

	stateA, err := loadRunDiffs(*dir, rest[0])
	if err != nil {
		fail(err)
	}
	stateB, err := loadRunDiffs(*dir, rest[1])
	if err != nil {
		fail(err)
	}
	stateReport := map[string][]trace.StateChange{}
	for realm, diffA := range stateA {
		if diffB, ok := stateB[realm]; ok {
			stateReport[realm] = trace.CompareState(diffA, diffB)
		} else {
			stateReport[realm] = trace.CompareState(diffA, trace.StateDiff{})
		}
	}
	for realm, diffB := range stateB {
		if _, ok := stateA[realm]; !ok {
			stateReport[realm] = trace.CompareState(trace.StateDiff{}, diffB)
		}
	}

	out := map[string]any{
		"ops":   report,
		"state": stateReport,
		"note":  "operation records and state diffs only; nothing was re-run",
	}
	body, _ := json.MarshalIndent(out, "", "  ")
	fmt.Println(string(body))
}

// loadRunOps reads every operation record of one trace id, in file order.
func loadRunOps(dir, id string) ([]trace.OpStep, error) {
	names, err := filepath.Glob(filepath.Join(dir, id+"_*_ops.json"))
	if err != nil {
		return nil, err
	}
	sort.Strings(names)
	steps := make([]trace.OpStep, 0)
	for _, name := range names {
		part, err := trace.LoadOps(name)
		if err != nil {
			return nil, err
		}
		steps = append(steps, part...)
	}
	return steps, nil
}

// loadRunDiffs reads the state diff of each realm for one trace id.
func loadRunDiffs(dir, id string) (map[string]trace.StateDiff, error) {
	names, err := filepath.Glob(filepath.Join(dir, id+"_*_diff.json"))
	if err != nil {
		return nil, err
	}
	out := map[string]trace.StateDiff{}
	for _, name := range names {
		diff, err := trace.LoadStateDiff(name)
		if err != nil {
			return nil, err
		}
		out[diff.Realm] = diff
	}
	return out, nil
}

// depList collects repeated -dep pkgpath=dir flags.
type depList []vm.Dependency

func (d *depList) String() string { return "" }

func (d *depList) Set(value string) error {
	idx := strings.Index(value, "=")
	if idx <= 0 || idx == len(value)-1 {
		return fmt.Errorf("expected pkgpath=dir, got %q", value)
	}
	*d = append(*d, vm.Dependency{PkgPath: value[:idx], Dir: value[idx+1:]})
	return nil
}

func fail(err error) {
	if err == nil {
		err = fmt.Errorf("unknown failure")
	}
	fmt.Fprintln(os.Stderr, "gnolens:", err)
	os.Exit(1)
}
