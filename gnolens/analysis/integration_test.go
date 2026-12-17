package analysis

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
	"github.com/realmlens/gnolens/vm"
)

// A real metered, cross-realm run feeds every analysis function end to end:
// gas rollup from the operation record, state grouping from call-boundary
// snapshots, call comparison from the call record, and the trace security
// rules. Nothing in this test is synthetic.
func TestAnalysisOnRealCrossRealmRun(t *testing.T) {
	out := t.TempDir()
	res, err := vm.Run(vm.Options{
		PkgDir:     filepath.Join("..", "testdata", "rlmain"),
		PkgPath:    "gno.land/r/demo/rlmain",
		TxID:       "anx",
		OutDir:     out,
		Ops:        true,
		Metered:    true,
		CallStates: true,
		Stdout:     io.Discard,
		MaxSteps:   100_000,
		Deps: []vm.Dependency{{
			PkgPath: "gno.land/r/demo/rlbank",
			Dir:     filepath.Join("..", "testdata", "rlbank"),
		}},
	})
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	if res.Err != "" {
		t.Fatalf("unexpected panic: %s", res.Err)
	}

	program := "gno.land~r~demo~rlmain"
	ops, err := trace.LoadOps(filepath.Join(out, trace.OpsFileName("anx", 0, program)))
	if err != nil {
		t.Fatalf("load ops: %v", err)
	}
	calls, err := trace.LoadCalls(filepath.Join(out, trace.CallFileName("anx", 0, program)))
	if err != nil {
		t.Fatalf("load calls: %v", err)
	}
	states, err := trace.LoadCallStates(filepath.Join(out, trace.CallStatesFileName("anx", 0, program)))
	if err != nil {
		t.Fatalf("load call states: %v", err)
	}
	meta, err := trace.LoadRunMeta(filepath.Join(out, trace.RunFileName("anx", 0, program)))
	if err != nil {
		t.Fatalf("load run meta: %v", err)
	}

	// Every operation carries the realm of its innermost frame.
	withRealm := 0
	for _, op := range ops {
		if op.Realm != "" {
			withRealm++
		}
	}
	if withRealm == 0 {
		t.Fatalf("no operation carries a realm (%d ops)", len(ops))
	}

	gas := AnalyzeGas(ops, GasOptions{TotalGas: meta.GasUsed, Metered: meta.Metered})
	if !gas.Metered || gas.TotalGas <= 0 {
		t.Fatalf("gas report: %+v", gas)
	}
	if gas.AttributedGas != gas.TotalGas {
		t.Fatalf("gas shares add to %d, total is %d", gas.AttributedGas, gas.TotalGas)
	}
	realms := map[string]int64{}
	for _, s := range gas.ByRealm {
		realms[s.Realm] = s.Gas
	}
	if realms["gno.land/r/demo/rlmain"] <= 0 {
		t.Fatalf("main realm missing from breakdown: %+v", gas.ByRealm)
	}
	if realms["gno.land/r/demo/rlbank"] <= 0 {
		t.Fatalf("cross-realm callee missing from breakdown: %+v", gas.ByRealm)
	}
	if len(gas.HotOps) == 0 {
		t.Fatal("no hot operations listed")
	}
	for i := 1; i < len(gas.HotOps); i++ {
		if gas.HotOps[i-1].Gas < gas.HotOps[i].Gas {
			t.Fatalf("hot ops not sorted: %+v", gas.HotOps)
		}
	}

	// Call-boundary snapshots attribute the bank state change to a bank call.
	groups := GroupCallStates(states)
	if groups.SnapshotCount == 0 || groups.ChangeCount == 0 {
		t.Fatalf("call-state grouping empty: %+v", groups)
	}
	foundBank := false
	for _, g := range groups.Groups {
		for _, ch := range g.Changes {
			if ch.Realm == "gno.land/r/demo/rlbank" && ch.Name == "Total" && ch.After == "10" {
				foundBank = true
				if g.Function != "Deposit" && g.Function != "main" && g.Function != "depositTwice" {
					t.Fatalf("unexpected owner for the bank change: %+v", g)
				}
			}
		}
	}
	if !foundBank {
		t.Fatalf("bank Total=10 change not grouped: %+v", groups.Groups)
	}

	// Comparing the run with itself aligns every call.
	same := CompareCalls(calls, calls)
	if same.Same != same.CallsA || same.Changed != 0 || same.FirstDivergence != -1 {
		t.Fatalf("self compare: %+v", same)
	}
	rows := make([]trace.CallEvent, 0, len(calls))
	rows = append(rows, calls[:2]...)
	rows = append(rows, trace.CallEvent{Seq: 0, Kind: "enter", Function: "Injected", Realm: "gno.land/r/demo/rlmain", Depth: 1})
	rows = append(rows, calls[2:]...)
	diff := CompareCalls(calls, rows)
	if diff.Inserted != 1 || diff.Removed != 0 {
		t.Fatalf("insert compare: %+v", diff)
	}

	// The trace security rules see the real cross-realm call as confirmed.
	findings := CheckTrace(calls, res.Err, nil)
	cross := 0
	for _, f := range findings {
		if f.Rule == RuleCrossRealmCall {
			cross++
			if f.Confidence != "confirmed" {
				t.Fatalf("cross-realm finding must be confirmed: %+v", f)
			}
			if f.Evidence.Realm != "gno.land/r/demo/rlbank" || f.Evidence.Function == "" || f.Evidence.Line == 0 {
				t.Fatalf("cross-realm evidence=%+v", f.Evidence)
			}
		}
	}
	if cross == 0 {
		t.Fatalf("no cross-realm finding from the real run: %+v", findings)
	}
}

// Without CallStates enabled the run writes no call-state file, so existing
// trace output is unchanged by default.
func TestCallStatesOffByDefaultWritesNoFile(t *testing.T) {
	out := t.TempDir()
	res, err := vm.Run(vm.Options{
		PkgDir:   filepath.Join("..", "testdata", "execclean"),
		PkgPath:  "gno.land/r/demo/execclean",
		TxID:     "aoff",
		OutDir:   out,
		Ops:      true,
		Stdout:   io.Discard,
		MaxSteps: 50_000,
	})
	if err != nil {
		t.Fatalf("run: %v", err)
	}
	for _, f := range res.Files {
		if strings.HasSuffix(f, "_callstates.json") {
			t.Fatalf("call-state file written with CallStates off: %s", f)
		}
	}
	entries, err := os.ReadDir(out)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), "_callstates.json") {
			t.Fatalf("call-state file on disk with CallStates off: %s", e.Name())
		}
	}
}
