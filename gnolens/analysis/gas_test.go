package analysis

import (
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func gasStep(op, fn, realm string, line uint64, gas int64) trace.OpStep {
	return trace.OpStep{Op: op, Function: fn, Realm: realm, File: "main.gno", Line: line, Stack: 1, Gas: gas}
}

// Metered readings assign each delta to the step that consumed it, and the
// function, realm and hot-op totals add up to the meter total.
func TestAnalyzeGasMeteredBreakdown(t *testing.T) {
	steps := []trace.OpStep{
		gasStep("OpA", "Foo", "gno.land/r/demo/a", 10, 10),
		gasStep("OpB", "Foo", "gno.land/r/demo/a", 11, 30),
		gasStep("OpC", "Bar", "gno.land/r/demo/b", 20, 60),
		gasStep("OpD", "Bar", "gno.land/r/demo/b", 21, 100),
	}
	report := AnalyzeGas(steps, GasOptions{TotalGas: 130, Metered: true, TopN: 2})

	if !report.Metered {
		t.Fatal("metered report must say metered")
	}
	if !strings.Contains(report.Source, "gas meter") {
		t.Fatalf("source does not name the meter: %q", report.Source)
	}
	if report.TotalGas != 130 || report.AttributedGas != 130 {
		t.Fatalf("total=%d attributed=%d, want 130/130", report.TotalGas, report.AttributedGas)
	}

	// Costs: the reading before step 0 (10) plus the 20 step 0 consumed
	// before step 1 began is step 0 = 30. Step 1 = 60-30 = 30. Step 2 =
	// 100-60 = 40. Step 3 = the rest of the meter (30). Sum = 130.
	if len(report.ByRealm) != 2 {
		t.Fatalf("byRealm=%+v", report.ByRealm)
	}
	if report.ByRealm[0].Realm != "gno.land/r/demo/b" || report.ByRealm[0].Gas != 70 {
		t.Fatalf("top realm=%+v, want demo/b 70", report.ByRealm[0])
	}
	if report.ByRealm[1].Realm != "gno.land/r/demo/a" || report.ByRealm[1].Gas != 60 {
		t.Fatalf("second realm=%+v, want demo/a 60", report.ByRealm[1])
	}
	if len(report.ByFunction) != 2 {
		t.Fatalf("byFunction=%+v", report.ByFunction)
	}
	if report.ByFunction[0].Function != "Bar" || report.ByFunction[0].Gas != 70 || report.ByFunction[0].Ops != 2 {
		t.Fatalf("top function=%+v", report.ByFunction[0])
	}
	if report.ByFunction[1].Function != "Foo" || report.ByFunction[1].Gas != 60 {
		t.Fatalf("second function=%+v", report.ByFunction[1])
	}
	if len(report.HotOps) != 2 {
		t.Fatalf("hot ops=%+v, want 2", report.HotOps)
	}
	if report.HotOps[0].Index != 2 || report.HotOps[0].Gas != 40 {
		t.Fatalf("top hot op=%+v, want index 2 gas 40", report.HotOps[0])
	}
	// Equal gas keeps the earlier index first.
	if report.HotOps[1].Index != 0 || report.HotOps[1].Gas != 30 {
		t.Fatalf("second hot op=%+v, want index 0 gas 30", report.HotOps[1])
	}

	sumRealm, sumFunc := int64(0), int64(0)
	for _, s := range report.ByRealm {
		sumRealm += s.Gas
	}
	for _, s := range report.ByFunction {
		sumFunc += s.Gas
	}
	if sumRealm != report.TotalGas || sumFunc != report.TotalGas {
		t.Fatalf("shares do not add up: realm=%d func=%d total=%d", sumRealm, sumFunc, report.TotalGas)
	}
}

// A run without a meter is never reported as zero cost with shares.
func TestAnalyzeGasUnmetered(t *testing.T) {
	steps := []trace.OpStep{
		gasStep("OpA", "Foo", "gno.land/r/demo/a", 10, 0),
		gasStep("OpB", "Bar", "gno.land/r/demo/a", 20, 0),
	}
	report := AnalyzeGas(steps, GasOptions{TotalGas: 0, Metered: false})

	if report.Metered {
		t.Fatal("an unmetered run must not report metered")
	}
	if report.TotalGas != 0 || len(report.ByRealm) != 0 || len(report.ByFunction) != 0 || len(report.HotOps) != 0 {
		t.Fatalf("unmetered report must have no shares: %+v", report)
	}
	if !strings.Contains(report.Source, "unmetered") || !strings.Contains(report.Note, "No gas meter") {
		t.Fatalf("unmetered report must say so: %q / %q", report.Source, report.Note)
	}
}

// Even with a meter flag, an empty record produces an empty report.
func TestAnalyzeGasEmpty(t *testing.T) {
	report := AnalyzeGas(nil, GasOptions{Metered: true, TotalGas: 50})
	if report.Metered || report.OpCount != 0 || report.TotalGas != 0 {
		t.Fatalf("empty input: %+v", report)
	}
	if len(report.ByRealm) != 0 || len(report.HotOps) != 0 {
		t.Fatalf("empty input must have no rows: %+v", report)
	}
}

// A restored reading never produces a negative cost, and the shares still add
// up to the meter total.
func TestAnalyzeGasBackwardsReadingIsClamped(t *testing.T) {
	steps := []trace.OpStep{
		gasStep("OpA", "Foo", "r/a", 1, 10),
		gasStep("OpB", "Foo", "r/a", 2, 5),
		gasStep("OpC", "Bar", "r/a", 3, 20),
	}
	report := AnalyzeGas(steps, GasOptions{TotalGas: 20, Metered: true})
	for _, op := range report.HotOps {
		if op.Gas < 0 {
			t.Fatalf("negative op gas: %+v", op)
		}
	}
	if report.AttributedGas != report.TotalGas {
		t.Fatalf("attributed=%d total=%d", report.AttributedGas, report.TotalGas)
	}
}

// Old operation records without a realm use the lookup when it is known, and
// an explicit label when it is not. Nothing is guessed.
func TestAnalyzeGasRealmFallback(t *testing.T) {
	steps := []trace.OpStep{
		{Op: "OpA", Function: "Mine", File: "main.gno", Gas: 0},
		{Op: "OpB", Function: "Other", File: "lib.gno", Gas: 40},
		{Op: "OpC", Function: "Unknown", File: "x.gno", Gas: 100},
	}
	report := AnalyzeGas(steps, GasOptions{
		Metered: true, TotalGas: 120,
		RealmByFunction: map[string]string{
			"Mine|main.gno": "gno.land/r/demo/mine",
			"Other":         "gno.land/r/demo/lib",
		},
	})
	got := map[string]int64{}
	for _, s := range report.ByRealm {
		got[s.Realm] = s.Gas
	}
	if got["gno.land/r/demo/mine"] != 40 {
		t.Fatalf("lookup by function|file failed: %+v", got)
	}
	if got["gno.land/r/demo/lib"] != 60 {
		t.Fatalf("lookup by function failed: %+v", got)
	}
	if _, ok := got[unknownRealm]; !ok {
		t.Fatalf("unknown realm must be labelled, got %+v", got)
	}
}

// A step with no function name is labelled, not dropped.
func TestAnalyzeGasTopLevelLabel(t *testing.T) {
	steps := []trace.OpStep{
		{Op: "OpA", File: "main.gno", Realm: "r/a", Gas: 5},
		{Op: "OpB", File: "main.gno", Realm: "r/a", Gas: 15},
	}
	report := AnalyzeGas(steps, GasOptions{Metered: true, TotalGas: 15})
	if len(report.ByFunction) != 1 || report.ByFunction[0].Function != topLevelName {
		t.Fatalf("top-level function label missing: %+v", report.ByFunction)
	}
	if report.ByFunction[0].Gas != 15 {
		t.Fatalf("gas=%d, want 15", report.ByFunction[0].Gas)
	}
}
