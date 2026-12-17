package analysis

import (
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func TestCapEvidence(t *testing.T) {
	refs := []EvidenceRef{{TraceID: "a"}, {TraceID: "b"}, {TraceID: "c"}}
	kept, total, truncated := CapEvidence(refs, 2)
	if len(kept) != 2 || total != 3 || !truncated {
		t.Fatalf("kept=%d total=%d truncated=%v", len(kept), total, truncated)
	}
	kept, total, truncated = CapEvidence(refs, 10)
	if len(kept) != 3 || total != 3 || truncated {
		t.Fatalf("no cap: kept=%d total=%d truncated=%v", len(kept), total, truncated)
	}
	kept, total, truncated = CapEvidence(nil, 2)
	if kept == nil || len(kept) != 0 || total != 0 || truncated {
		t.Fatalf("nil input must give an empty array, not nil: %#v", kept)
	}
}

// Metered gas evidence points at real operation entries: the index is in the
// merged record, and the location, function, realm and gas equal that entry's
// measured cost.
func TestGasEvidenceMatchesOperations(t *testing.T) {
	steps := []trace.OpStep{
		gasStep("OpA", "Foo", "r/a", 10, 10),
		gasStep("OpB", "Foo", "r/a", 11, 30),
		gasStep("OpC", "Bar", "r/b", 20, 60),
		gasStep("OpD", "Bar", "r/b", 21, 100),
	}
	report := AnalyzeGas(steps, GasOptions{TotalGas: 130, Metered: true, TopN: 10})
	refs := GasEvidence("tx1", report)
	if len(refs) != len(report.HotOps) || len(refs) == 0 {
		t.Fatalf("evidence=%d hotOps=%d", len(refs), len(report.HotOps))
	}
	hot := map[int]int64{}
	for _, op := range report.HotOps {
		hot[op.Index] = op.Gas
	}
	for _, ref := range refs {
		if ref.TraceID != "tx1" || ref.Kind != "operation" || ref.OperationIndex == nil || ref.Gas == nil {
			t.Fatalf("incomplete evidence: %+v", ref)
		}
		idx := *ref.OperationIndex
		if idx < 0 || idx >= len(steps) {
			t.Fatalf("operation index %d out of range", idx)
		}
		step := steps[idx]
		if ref.File != step.File || ref.Line != step.Line || ref.Function != step.Function || ref.Realm != step.Realm {
			t.Fatalf("evidence %+v does not match operation %+v", ref, step)
		}
		if *ref.Gas != hot[idx] {
			t.Fatalf("gas %d does not match measured cost %d", *ref.Gas, hot[idx])
		}
		if ref.GasMeasurement != MeasurementMetered {
			t.Fatalf("measurement=%q", ref.GasMeasurement)
		}
	}
}

// An unmetered report produces no operation gas evidence, only a gas-meta
// reference that says no meter ran.
func TestGasEvidenceUnmeteredHasNoOperationGas(t *testing.T) {
	steps := []trace.OpStep{gasStep("OpA", "Foo", "r/a", 10, 0)}
	report := AnalyzeGas(steps, GasOptions{Metered: false})
	refs := GasEvidence("tx2", report)
	if len(refs) != 1 {
		t.Fatalf("evidence=%+v", refs)
	}
	ref := refs[0]
	if ref.Kind != "gas-meta" || ref.Gas != nil || ref.OperationIndex != nil {
		t.Fatalf("unmetered evidence must not point at an operation cost: %+v", ref)
	}
	if ref.GasMeasurement != MeasurementUnmetered {
		t.Fatalf("measurement=%q", ref.GasMeasurement)
	}
}

// State evidence copies the recorded change and keeps the call owner.
func TestStateEvidenceCarriesChangeAndCall(t *testing.T) {
	base := pkgs("r/a", "X", "0", "r/b", "N", "0")
	afterDeposit := pkgs("r/a", "X", "0", "r/b", "N", "5")
	s := snap(1, "exit", "Deposit", "r/b", 1, afterDeposit)
	s.File = "bank.gno"
	s.Line = 42
	doc := trace.CallStatesFile{Snapshots: []trace.CallStateSnapshot{
		snap(-1, "baseline", "", "", 0, base),
		snap(0, "enter", "main", "r/a", 0, base),
		snap(1, "enter", "Deposit", "r/b", 1, base),
		s,
	}}
	groups := GroupCallStates(doc)
	refs := StateEvidence("tx3", groups)
	if len(refs) != 1 {
		t.Fatalf("evidence=%+v", refs)
	}
	ref := refs[0]
	if ref.TraceID != "tx3" || ref.Kind != "state-change" || ref.Confidence != "confirmed" {
		t.Fatalf("evidence=%+v", ref)
	}
	if ref.Function != "Deposit" || ref.Realm != "r/b" || ref.File != "bank.gno" || ref.Line != 42 {
		t.Fatalf("call evidence=%+v", ref)
	}
	if ref.StateChange == nil || ref.StateChange.Realm != "r/b" || ref.StateChange.Name != "N" ||
		ref.StateChange.Before != "0" || ref.StateChange.After != "5" {
		t.Fatalf("state change ref=%+v", ref.StateChange)
	}
	if ref.Seq == nil || *ref.Seq != 1 {
		t.Fatalf("seq=%+v", ref.Seq)
	}
}

// Fallback state evidence lists the plain diffs and says no call boundary was
// recorded.
func TestStateDiffsEvidenceFallback(t *testing.T) {
	diffs := map[string]trace.StateDiff{
		"r/a": {Realm: "r/a", Changes: []trace.StateChange{{Name: "X", Before: "1", After: "2", Kind: "changed"}}},
	}
	refs := StateDiffsEvidence("tx4", diffs)
	if len(refs) != 1 || refs[0].StateChange == nil || refs[0].StateChange.Name != "X" {
		t.Fatalf("evidence=%+v", refs)
	}
	if refs[0].Seq != nil || refs[0].Function != "" {
		t.Fatalf("fallback must not invent a call: %+v", refs[0])
	}
}

// Call comparison evidence uses each side's own trace id and only cites rows
// that exist in the report.
func TestCallCompareEvidenceSides(t *testing.T) {
	a := []trace.CallEvent{
		{Seq: 0, Kind: "enter", Function: "main", Realm: "r/a", File: "main.gno", Line: 1},
		{Seq: 1, Kind: "enter", Function: "bump", Realm: "r/a", File: "main.gno", Line: 5},
	}
	b := []trace.CallEvent{
		{Seq: 0, Kind: "enter", Function: "main", Realm: "r/a", File: "main.gno", Line: 1},
		{Seq: 1, Kind: "enter", Function: "audit", Realm: "r/a", File: "main.gno", Line: 4},
		{Seq: 2, Kind: "enter", Function: "bump", Realm: "r/b", File: "main.gno", Line: 6},
	}
	report := CompareCalls(a, b)
	refs := CallCompareEvidence("ta", "tb", report)
	if len(refs) == 0 {
		t.Fatal("no call evidence")
	}
	for _, ref := range refs {
		if ref.TraceID != "ta" && ref.TraceID != "tb" {
			t.Fatalf("unknown trace id: %+v", ref)
		}
		if ref.Seq == nil || ref.Function == "" || ref.Confidence != "confirmed" {
			t.Fatalf("incomplete call evidence: %+v", ref)
		}
		if ref.TraceID == "ta" && ref.Function == "audit" {
			t.Fatal("side A evidence cites a call that only exists on side B")
		}
	}
}

// State diff comparison evidence cites only sides that actually contain the
// change, and keeps the other side's values for a differs row.
func TestStateCompareEvidenceSides(t *testing.T) {
	a := map[string]trace.StateDiff{"r/a": {Realm: "r/a", Changes: []trace.StateChange{
		{Name: "OnlyA", After: "1", Kind: "added"},
		{Name: "Diff", Before: "1", After: "2", Kind: "changed"},
	}}}
	b := map[string]trace.StateDiff{"r/a": {Realm: "r/a", Changes: []trace.StateChange{
		{Name: "Diff", Before: "1", After: "3", Kind: "changed"},
	}}}
	report := CompareStateDiffs(a, b)
	refs := StateCompareEvidence("ta", "tb", report)
	if len(refs) != 2 {
		t.Fatalf("evidence=%+v", refs)
	}
	for _, ref := range refs {
		if ref.StateChange == nil {
			t.Fatalf("missing state change ref: %+v", ref)
		}
		switch ref.StateChange.Name {
		case "OnlyA":
			if ref.TraceID != "ta" || ref.OtherChange != nil {
				t.Fatalf("only-in-a evidence: %+v", ref)
			}
		case "Diff":
			if ref.OtherChange == nil || ref.StateChange.After != "2" || ref.OtherChange.After != "3" {
				t.Fatalf("differs evidence: %+v", ref)
			}
		default:
			t.Fatalf("unexpected ref %+v", ref)
		}
	}
}

// Findings keep their classification and location.
func TestFindingsEvidenceKeepsClassification(t *testing.T) {
	calls := []trace.CallEvent{
		traceCall("enter", 0, "main", "r/a", false),
		traceCall("enter", 1, "Deposit", "r/b", true),
	}
	findings := CheckTrace(calls, "", nil)
	refs := FindingsEvidence("tx5", findings)
	if len(refs) != 1 {
		t.Fatalf("evidence=%+v", refs)
	}
	ref := refs[0]
	if ref.Kind != "finding" || ref.Confidence != "confirmed" || ref.Rule != RuleCrossRealmCall {
		t.Fatalf("evidence=%+v", ref)
	}
	if ref.Seq == nil || *ref.Seq != 1 || ref.File != "main.gno" || ref.Line != 12 {
		t.Fatalf("evidence location=%+v", ref)
	}
}

// SourceLineAt returns the real line, skips wrong lines and never invents text.
func TestSourceLineAt(t *testing.T) {
	sources := map[string]map[string]string{
		"gno.land/r/demo/board": {"board.gno": "package board\n\nvar Count int\n\nfunc Bump() {\n\tCount = Count + 1\n}\n"},
	}
	if got := SourceLineAt(sources, "gno.land/r/demo/board", "board.gno", 6); got != "Count = Count + 1" {
		t.Fatalf("line 6=%q", got)
	}
	if got := SourceLineAt(sources, "gno.land/r/demo/board", "other/pkg/board.gno", 3); got != "var Count int" {
		t.Fatalf("base name lookup=%q", got)
	}
	if got := SourceLineAt(sources, "gno.land/r/demo/board", "board.gno", 99); got != "" {
		t.Fatalf("out-of-range line must be empty, got %q", got)
	}
	if got := SourceLineAt(sources, "gno.land/r/demo/board", "missing.gno", 1); got != "" {
		t.Fatalf("missing file must be empty, got %q", got)
	}
	if got := SourceLineAt(nil, "r/a", "a.gno", 1); got != "" {
		t.Fatalf("nil sources must be empty, got %q", got)
	}
}
