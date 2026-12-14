package vm

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func runFixture(t *testing.T, name, tx string) (*Result, string) {
	t.Helper()
	out := t.TempDir()
	res, err := Run(Options{
		PkgDir:   filepath.Join("..", "testdata", name),
		PkgPath:  "gno.land/r/demo/" + name,
		TxID:     tx,
		OutDir:   out,
		Locals:   true,
		MaxSteps: 50_000,
	})
	if err != nil {
		t.Fatalf("run %s: %v", name, err)
	}
	return res, out
}

func readTrace(t *testing.T, path string) []trace.TraceNode {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var nodes []trace.TraceNode
	if err := json.Unmarshal(body, &nodes); err != nil {
		t.Fatalf("decode %s: %v", path, err)
	}
	return nodes
}

func walk(nodes []trace.TraceNode, fn func(trace.TraceNode)) {
	for _, n := range nodes {
		fn(n)
		walk(n.Children, fn)
	}
}

func TestRunCapturesRealGnoTrace(t *testing.T) {
	res, out := runFixture(t, "execpanic", "txbug")

	if res.Sections != 1 {
		t.Fatalf("want 1 section for a single-package run, got %d", res.Sections)
	}
	if res.Steps < 10 {
		t.Fatalf("too few steps, trace is empty: %d", res.Steps)
	}
	if !strings.Contains(res.Err, "campaign vault") {
		t.Fatalf("panic text not captured: %q", res.Err)
	}

	traceFile := filepath.Join(out, trace.FileName("txbug", 0, "gno.land~r~demo~execpanic", 0))
	stateFile := filepath.Join(out, trace.StateFileName("txbug", 0, "gno.land~r~demo~execpanic"))

	nodes := readTrace(t, traceFile)
	if len(nodes) == 0 {
		t.Fatal("empty trace")
	}

	var (
		sawMain, sawDepositDecl, sawAddDecl bool
		sawCall, sawLog, sawError           bool
	)
	walk(nodes, func(n trace.TraceNode) {
		if n.Step.Function == nil {
			return
		}
		fn := *n.Step.Function
		switch {
		case fn == "main" && !n.Step.Call && n.Step.Line > 0:
			sawMain = true
		case fn == "deposit" && !n.Step.Call && n.Step.Line > 0:
			sawDepositDecl = true
		case fn == "add" && !n.Step.Call && n.Step.Line > 0:
			sawAddDecl = true
		case fn == "add" && n.Step.Call:
			sawCall = true
		case fn == "deposit 2" && n.Step.Line == 0:
			sawLog = true
		case strings.Contains(fn, "campaign vault") && n.Step.Call && n.Step.Line == 0:
			sawError = true
		}
	})
	if !sawMain || !sawDepositDecl || !sawAddDecl {
		t.Fatalf("missing function nodes: main=%v deposit=%v add=%v", sawMain, sawDepositDecl, sawAddDecl)
	}
	if !sawCall {
		t.Fatal("missing CALL node for add")
	}
	if !sawLog {
		t.Fatal("missing LOG node for 'deposit 2'")
	}
	if !sawError {
		t.Fatal("missing ERROR node")
	}

	// Every source location must be real. A line is accepted only when the
	// parsed source has it, and a named declaration must be the function the
	// AST says encloses that line.
	idx, err := BuildSourceIndex(map[string]string{"main.gno": mustRead(t, filepath.Join("..", "testdata", "execpanic", "main.gno"))})
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	walk(nodes, func(n trace.TraceNode) {
		if n.Step.File == "" {
			return
		}
		if n.Step.File != "main.gno" {
			t.Fatalf("invented file name %q", n.Step.File)
		}
		if !idx.HasLine(n.Step.File, n.Step.Line) {
			t.Fatalf("invented line %s:%d", n.Step.File, n.Step.Line)
		}
		if n.Step.Function != nil && !n.Step.Call && n.Step.Line > 0 {
			got := idx.NameOf(n.Step.File, n.Step.Line)
			if got != *n.Step.Function {
				t.Fatalf("%s:%d is attributed to %q, AST says %q",
					n.Step.File, n.Step.Line, *n.Step.Function, got)
			}
		}
		checked++
	})
	if checked == 0 {
		t.Fatal("no source locations in the trace")
	}

	// The state dump sits next to the trace when a program fails.
	body, err := os.ReadFile(stateFile)
	if err != nil {
		t.Fatalf("missing state dump: %v", err)
	}
	var state map[string]any
	if err := json.Unmarshal(body, &state); err != nil {
		t.Fatalf("bad state dump: %v", err)
	}
	if state["a"] == nil || state["b"] == nil {
		t.Fatalf("locals not captured: %v", state)
	}
}

func TestRunSuccessHasNoErrorFile(t *testing.T) {
	res, out := runFixture(t, "execclean", "txok")

	if res.Err != "" {
		t.Fatalf("unexpected panic: %s", res.Err)
	}
	var traced []string
	for _, name := range res.Files {
		if strings.HasSuffix(name, "_error.json") {
			t.Fatalf("a successful run must not write an error file: %s", name)
		}
		if strings.HasSuffix(name, "_diff.json") || strings.HasSuffix(name, "_ops.json") ||
			strings.HasSuffix(name, "_calls.json") || strings.HasSuffix(name, "_run.json") {
			continue
		}
		traced = append(traced, name)
	}
	if len(traced) != 1 {
		t.Fatalf("a successful run must write one trace file, got %v", res.Files)
	}
	if _, err := os.Stat(filepath.Join(out, trace.StateFileName("txok", 0, "gno.land~r~demo~execclean"))); !os.IsNotExist(err) {
		t.Fatalf("state file must not exist on success: %v", err)
	}

	nodes := readTrace(t, traced[0])
	sawNested, sawLog := false, false
	walk(nodes, func(n trace.TraceNode) {
		if n.Step.Function == nil {
			return
		}
		if *n.Step.Function == "bump" && n.Step.Call {
			sawNested = true
		}
		if *n.Step.Function == "deposited 4" && n.Step.Line == 0 {
			sawLog = true
		}
	})
	if !sawNested {
		t.Fatal("nested call not traced")
	}
	if !sawLog {
		t.Fatal("log not attached")
	}
}

func TestTraceFileNameFormat(t *testing.T) {
	res, _ := runFixture(t, "execclean", "abc123")
	want := trace.FileName("abc123", 0, "gno.land~r~demo~execclean", 0)
	if filepath.Base(res.Files[0]) != want {
		t.Fatalf("got %q, want %q", filepath.Base(res.Files[0]), want)
	}
}

func mustRead(t *testing.T, path string) string {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func TestOpsModeRecordsEveryOperation(t *testing.T) {
	out := t.TempDir()
	res, err := Run(Options{
		PkgDir:   filepath.Join("..", "testdata", "execpanic"),
		PkgPath:  "gno.land/r/demo/execpanic",
		TxID:     "txops",
		OutDir:   out,
		Ops:      true,
		MaxSteps: 20_000,
	})
	if err != nil {
		t.Fatalf("run: %v", err)
	}

	var opsPath string
	for _, name := range res.Files {
		if strings.HasSuffix(name, "_ops.json") {
			opsPath = name
		}
	}
	if opsPath == "" {
		t.Fatalf("no operation file written: %v", res.Files)
	}

	body, err := os.ReadFile(opsPath)
	if err != nil {
		t.Fatal(err)
	}
	var steps []trace.OpStep
	if err := json.Unmarshal(body, &steps); err != nil {
		t.Fatalf("decode ops: %v", err)
	}
	if len(steps) < 100 {
		t.Fatalf("too few operations, want a full run: %d", len(steps))
	}
	for i, step := range steps {
		if !strings.HasPrefix(step.Op, "Op") {
			t.Fatalf("step %d has no opcode name: %q", i, step.Op)
		}
		if step.Line == 0 {
			t.Fatalf("step %d has no source line", i)
		}
		if step.Stack < 0 {
			t.Fatalf("step %d has a negative stack depth", i)
		}
		if i > 0 && step.Gas < steps[i-1].Gas {
			t.Fatalf("gas meter went backwards at step %d: %d < %d", i, step.Gas, steps[i-1].Gas)
		}
	}
	if !strings.Contains(res.Err, "campaign vault") {
		t.Fatalf("panic text not captured: %q", res.Err)
	}

	distinct := map[string]bool{}
	for _, step := range steps {
		distinct[step.Op] = true
	}
	if len(distinct) < 10 {
		t.Fatalf("too few distinct opcodes, record looks flat: %v", distinct)
	}
	for _, want := range []string{"OpCall", "OpAssign"} {
		if !distinct[want] {
			t.Fatalf("opcode %s missing from the record: %v", want, distinct)
		}
	}
}

func TestStateDiffCapturesPackageChanges(t *testing.T) {
	out := t.TempDir()
	res, err := Run(Options{
		PkgDir:   filepath.Join("..", "testdata", "state"),
		PkgPath:  "gno.land/r/demo/state",
		TxID:     "txstate",
		OutDir:   out,
		MaxSteps: 50_000,
	})
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	var diffPath string
	for _, name := range res.Files {
		if strings.HasSuffix(name, "_diff.json") {
			diffPath = name
		}
	}
	if diffPath == "" {
		t.Fatalf("no state diff written: %v", res.Files)
	}
	body, err := os.ReadFile(diffPath)
	if err != nil {
		t.Fatal(err)
	}
	var diff trace.StateDiff
	if err := json.Unmarshal(body, &diff); err != nil {
		t.Fatalf("decode diff: %v", err)
	}
	if diff.Realm != "gno.land/r/demo/state" {
		t.Fatalf("wrong realm: %q", diff.Realm)
	}
	got := map[string]trace.StateChange{}
	for _, change := range diff.Changes {
		got[change.Name] = change
	}
	if c := got["Counter"]; c.Before != "0" || c.After != "3" || c.Kind != "changed" {
		t.Fatalf("Counter change wrong: %+v", c)
	}
	if c := got["Total"]; c.Before != "0" || c.After != "3" || c.Kind != "changed" {
		t.Fatalf("Total change wrong: %+v", c)
	}
}

func TestManifestRecordsEveryFileWithDigest(t *testing.T) {
	out := t.TempDir()
	res, err := Run(Options{
		PkgDir:   filepath.Join("..", "testdata", "state"),
		PkgPath:  "gno.land/r/demo/state",
		TxID:     "txman",
		OutDir:   out,
		Ops:      true,
		MaxSteps: 50_000,
	})
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	body, err := os.ReadFile(filepath.Join(out, "realmlens-manifest.json"))
	if err != nil {
		t.Fatalf("manifest missing: %v", err)
	}
	var manifest struct {
		Format int `json:"formatVersion"`
		Runs   map[string]struct {
			Files []struct {
				Name   string `json:"name"`
				Kind   string `json:"kind"`
				SHA256 string `json:"sha256"`
			} `json:"files"`
		} `json:"runs"`
	}
	if err := json.Unmarshal(body, &manifest); err != nil {
		t.Fatalf("decode manifest: %v", err)
	}
	if manifest.Format != 2 {
		t.Fatalf("format = %d, want 2", manifest.Format)
	}
	run, ok := manifest.Runs["txman"]
	if !ok {
		t.Fatal("run entry missing")
	}
	if len(run.Files) != len(res.Files) {
		t.Fatalf("manifest lists %d files, run wrote %d", len(run.Files), len(res.Files))
	}
	kinds := map[string]bool{}
	for _, entry := range run.Files {
		if len(entry.SHA256) != 64 {
			t.Fatalf("%s has no sha256: %q", entry.Name, entry.SHA256)
		}
		kinds[entry.Kind] = true
		body, err := os.ReadFile(filepath.Join(out, entry.Name))
		if err != nil {
			t.Fatalf("read %s: %v", entry.Name, err)
		}
		sum := sha256.Sum256(body)
		if hex.EncodeToString(sum[:]) != entry.SHA256 {
			t.Fatalf("%s digest does not match the file", entry.Name)
		}
	}
	for _, want := range []string{"trace", "ops", "diff"} {
		if !kinds[want] {
			t.Fatalf("manifest has no %s file: %v", want, kinds)
		}
	}
}
