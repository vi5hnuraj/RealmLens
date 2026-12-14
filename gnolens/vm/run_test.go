package vm

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

type fixtureRun struct {
	res   *Result
	nodes []trace.TraceNode
	raw   []byte
}

func runWithDeps(t *testing.T, dir, pkgPath string, deps []Dependency) fixtureRun {
	t.Helper()
	out := t.TempDir()
	res, err := Run(Options{
		PkgDir:   filepath.Join("..", "testdata", dir),
		PkgPath:  pkgPath,
		TxID:     dir,
		OutDir:   out,
		Stdout:   io.Discard,
		Deps:     deps,
		MaxSteps: 100000,
	})
	if err != nil {
		t.Fatalf("run %s: %v", dir, err)
	}
	if len(res.Files) == 0 {
		t.Fatalf("run %s produced no trace file", dir)
	}
	raw, err := os.ReadFile(res.Files[0])
	if err != nil {
		t.Fatalf("read trace: %v", err)
	}
	var nodes []trace.TraceNode
	if err := json.Unmarshal(raw, &nodes); err != nil {
		t.Fatalf("decode trace: %v", err)
	}
	return fixtureRun{res: res, nodes: nodes, raw: raw}
}

// walkNodes visits every node in trace order.
func walkNodes(nodes []trace.TraceNode, fn func(trace.TraceNode)) {
	for _, n := range nodes {
		fn(n)
		walkNodes(n.Children, fn)
	}
}

func logsOf(run fixtureRun) []string {
	var logs []string
	walkNodes(run.nodes, func(n trace.TraceNode) {
		if n.Step.Function != nil && !n.Step.Call && n.Step.File == "" {
			logs = append(logs, *n.Step.Function)
		}
	})
	return logs
}

func functionsOf(run fixtureRun) map[string]int {
	seen := map[string]int{}
	walkNodes(run.nodes, func(n trace.TraceNode) {
		if n.Step.Function != nil {
			seen[*n.Step.Function]++
		}
	})
	return seen
}

func realmsOf(run fixtureRun) map[string]bool {
	seen := map[string]bool{}
	walkNodes(run.nodes, func(n trace.TraceNode) {
		if n.Step.Realm != "" {
			seen[n.Step.Realm] = true
		}
	})
	return seen
}

func containsLog(logs []string, want string) bool {
	for _, l := range logs {
		if strings.Contains(l, want) {
			return true
		}
	}
	return false
}

func TestRunRecursion(t *testing.T) {
	run := runWithDeps(t, "recursion", "gno.land/r/demo/recursion", nil)
	if run.res.Sections != 1 {
		t.Fatalf("sections = %d, want 1", run.res.Sections)
	}
	fns := functionsOf(run)
	if fns["factorial"] < 4 {
		t.Errorf("factorial frames = %d, want at least 4", fns["factorial"])
	}
	if fns["fib"] < 5 {
		t.Errorf("fib frames = %d, want at least 5", fns["fib"])
	}
	logs := logsOf(run)
	if !containsLog(logs, "factorial 4 = 24") {
		t.Errorf("missing factorial log, got %v", logs)
	}
	if !containsLog(logs, "fib 5 = 5") {
		t.Errorf("missing fib log, got %v", logs)
	}
}

func TestRunMultiplePackages(t *testing.T) {
	run := runWithDeps(t, "multipkg", "gno.land/r/demo/multipkg", []Dependency{
		{PkgPath: "gno.land/p/demo/rlmath", Dir: filepath.Join("..", "testdata", "rlmath")},
	})
	if run.res.Sections != 1 {
		t.Fatalf("sections = %d, want 1: one top-level run must not split per package", run.res.Sections)
	}
	realms := realmsOf(run)
	if !realms["gno.land/p/demo/rlmath"] {
		t.Errorf("no step from the imported package, realms = %v", realms)
	}
	if !realms["gno.land/r/demo/multipkg"] {
		t.Errorf("no step from the main package, realms = %v", realms)
	}
	logs := logsOf(run)
	if !containsLog(logs, "double 4 = 8") {
		t.Errorf("missing call log, got %v", logs)
	}
	if !containsLog(logs, "sum = 12") {
		t.Errorf("missing loop log, got %v", logs)
	}
}

func TestRunInterRealm(t *testing.T) {
	run := runWithDeps(t, "rlmain", "gno.land/r/demo/rlmain", []Dependency{
		{PkgPath: "gno.land/r/demo/rlbank", Dir: filepath.Join("..", "testdata", "rlbank")},
	})
	if run.res.Sections != 1 {
		t.Fatalf("sections = %d, want 1", run.res.Sections)
	}
	realms := realmsOf(run)
	if !realms["gno.land/r/demo/rlbank"] {
		t.Errorf("no step from the called realm, realms = %v", realms)
	}
	calls := 0
	walkNodes(run.nodes, func(n trace.TraceNode) {
		if n.Step.Call && n.Step.Function != nil && *n.Step.Function == "Deposit" {
			calls++
		}
	})
	if calls != 2 {
		t.Errorf("Deposit call nodes = %d, want 2", calls)
	}
	logs := logsOf(run)
	if !containsLog(logs, "bank deposit 5 total 5") || !containsLog(logs, "bank deposit 5 total 10") {
		t.Errorf("cross-realm logs wrong, got %v", logs)
	}
	if !containsLog(logs, "main sees total 15") {
		t.Errorf("missing caller log, got %v", logs)
	}
}

func TestRunStateAndRecoveredPanic(t *testing.T) {
	run := runWithDeps(t, "state", "gno.land/r/demo/state", nil)
	if run.res.Err != "" {
		t.Fatalf("unexpected error: %s", run.res.Err)
	}
	logs := logsOf(run)
	if !containsLog(logs, "after one: 1") {
		t.Errorf("missing first mutation log, got %v", logs)
	}
	if !containsLog(logs, "after three: 3") {
		t.Errorf("missing second mutation log, got %v", logs)
	}
	if !containsLog(logs, "recovered: inner boom") {
		t.Errorf("missing recovered panic log, got %v", logs)
	}
}

func TestRunExecutionError(t *testing.T) {
	run := runWithDeps(t, "execerror", "gno.land/r/demo/execerror", nil)
	if !strings.Contains(run.res.Err, "slice index out of bounds: 7") {
		t.Fatalf("error = %q, want slice index error", run.res.Err)
	}
	// The run writes the trace, the call record, the run metadata, the
	// state dump and the state diff. Every one of them is a real artefact.
	var sawStateDump bool
	for _, name := range run.res.Files {
		if strings.HasSuffix(name, "_error.json") {
			sawStateDump = true
		}
	}
	if !sawStateDump {
		t.Errorf("no state dump named _error.json in %v", run.res.Files)
	}

	// The error text is the last node of the trace tree.
	sawError := false
	walkNodes(run.nodes, func(n trace.TraceNode) {
		if n.Step.Call && n.Step.Line == 0 && n.Step.Function != nil &&
			strings.Contains(*n.Step.Function, "slice index out of bounds: 7") {
			sawError = true
		}
	})
	if !sawError {
		t.Error("trace has no ERROR node with the VM error text")
	}
}

func TestRunReportsPackageInitErrors(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "main.gno"), []byte("package broken\nfunc main() { this is not go }\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "gnomod.toml"), []byte("module = \"gno.land/r/demo/broken\"\ngno = \"0.9\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := Run(Options{
		PkgDir:   dir,
		PkgPath:  "gno.land/r/demo/broken",
		TxID:     "broken",
		OutDir:   t.TempDir(),
		Stdout:   io.Discard,
		MaxSteps: 1000,
	})
	if err == nil {
		t.Fatal("expected an error for a package that does not compile")
	}
}

func TestLogNodesCarryInstruction(t *testing.T) {
	run := runWithDeps(t, "state", "gno.land/r/demo/state", nil)
	found := 0
	walkNodes(run.nodes, func(n trace.TraceNode) {
		if n.Step.Function != nil && !n.Step.Call && n.Step.File == "" {
			found++
			if n.Instruction != 0 {
				t.Errorf("log node instruction = %d, want 0 for a single message", n.Instruction)
			}
		}
	})
	if found != 3 {
		t.Errorf("log nodes = %d, want 3", found)
	}
}

func TestResultKeepsTraceAndErrorSeparate(t *testing.T) {
	run := runWithDeps(t, "execpanic", "gno.land/r/demo/execpanic", nil)
	if run.res.Err == "" {
		t.Fatal("execpanic must report its panic")
	}
	var traceFile, errorFile string
	for _, name := range run.res.Files {
		switch {
		case strings.HasSuffix(name, "_error.json"):
			errorFile = name
		case strings.HasSuffix(name, "_diff.json"), strings.HasSuffix(name, "_ops.json"):
		default:
			traceFile = name
		}
	}
	if traceFile == "" || errorFile == "" {
		t.Fatalf("expected a trace file and an error file, got %v", run.res.Files)
	}
}
