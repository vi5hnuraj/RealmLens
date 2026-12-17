package analysis

import (
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func opAt(fn, realm, file string, line uint64, gas int64) trace.OpStep {
	return trace.OpStep{
		Op: "OpCall", Function: fn, Realm: realm, File: file, Line: line, Stack: 1, Gas: gas,
	}
}

func failedInput() DiagnosisInput {
	src := "package board\n\nvar Total int\n\nfunc Bump(cur realm) {\n\tTotal = Total + 1\n}\n"
	return DiagnosisInput{
		TraceID: "fail1",
		Meta: trace.RunMeta{
			TraceID: "fail1", Metered: true, GasUsed: 130, GasLimit: 1000, Panic: "boom",
		},
		Ops: []trace.OpStep{
			opAt("main", "gno.land/r/demo/board", "board.gno", 1, 10),
			opAt("Bump", "gno.land/r/demo/board", "board.gno", 6, 30),
			opAt("Bump", "gno.land/r/demo/board", "board.gno", 6, 60),
			opAt("Bump", "gno.land/r/demo/board", "board.gno", 6, 100),
		},
		Calls: []trace.CallEvent{
			{Seq: 0, Kind: "enter", Function: "main", Realm: "gno.land/r/demo/board", File: "board.gno", Line: 1},
			{Seq: 1, Kind: "enter", Function: "Bump", Realm: "gno.land/r/demo/board", File: "board.gno", Line: 6},
		},
		Diffs: map[string]trace.StateDiff{
			"gno.land/r/demo/board": {Realm: "gno.land/r/demo/board", Changes: []trace.StateChange{
				{Name: "Total", Before: "0", After: "1", Kind: "changed"},
			}},
		},
		Sources: map[string]map[string]string{
			"gno.land/r/demo/board": {"board.gno": src},
		},
	}
}

// A failed run gets a panic diagnosis with evidence that points at the last
// recorded operation and the recorded state change.
func TestDiagnosePanicWithEvidence(t *testing.T) {
	in := failedInput()
	d := Diagnose(in)
	if !d.Failed || d.FailureType != "panic" || d.Panic != "boom" {
		t.Fatalf("diagnosis=%+v", d)
	}
	if !strings.Contains(d.Summary, "boom") || !strings.Contains(d.Summary, "130") {
		t.Fatalf("summary=%q", d.Summary)
	}
	if !strings.Contains(d.Note, "no model") {
		t.Fatalf("note must say no model is called: %q", d.Note)
	}
	if len(d.Observations) == 0 {
		t.Fatal("no observations")
	}
	var sawLastOp, sawState, sawFailure bool
	for _, ref := range d.Evidence {
		if ref.TraceID != "fail1" {
			t.Fatalf("evidence trace id=%q", ref.TraceID)
		}
		if ref.Kind == "failure" && ref.OperationIndex != nil {
			sawFailure = true
			idx := *ref.OperationIndex
			if idx < 0 || idx >= len(in.Ops) {
				t.Fatalf("failure op index %d out of range", idx)
			}
			if ref.File != in.Ops[idx].File || ref.Line != in.Ops[idx].Line {
				t.Fatalf("failure evidence %+v does not match op %+v", ref, in.Ops[idx])
			}
		}
		if ref.Kind == "state-change" {
			sawState = true
			if ref.StateChange == nil || ref.StateChange.Name != "Total" || ref.StateChange.After != "1" {
				t.Fatalf("state evidence=%+v", ref)
			}
		}
		if ref.Kind == "finding" && ref.Rule == RuleStateChangeAtFailure {
			sawLastOp = true
		}
	}
	if !sawFailure || !sawState || !sawLastOp {
		t.Fatalf("missing evidence: failure=%v state=%v finding=%v", sawFailure, sawState, sawLastOp)
	}
}

// A metered run that did not fail says so and reports the measured gas.
func TestDiagnoseSuccessMetered(t *testing.T) {
	in := DiagnosisInput{
		TraceID: "ok1",
		Meta:    trace.RunMeta{TraceID: "ok1", Metered: true, GasUsed: 40, GasLimit: 1000},
		Ops:     []trace.OpStep{opAt("main", "r/a", "main.gno", 1, 20), opAt("main", "r/a", "main.gno", 2, 40)},
	}
	d := Diagnose(in)
	if d.Failed || d.FailureType != "none" {
		t.Fatalf("diagnosis=%+v", d)
	}
	if !d.Gas.Metered || d.Gas.TotalGas != 40 {
		t.Fatalf("gas=%+v", d.Gas)
	}
	if !strings.Contains(d.Summary, "40") {
		t.Fatalf("summary=%q", d.Summary)
	}
}

// An unmetered run never claims gas cost.
func TestDiagnoseUnmetered(t *testing.T) {
	in := DiagnosisInput{
		TraceID: "u1",
		Meta:    trace.RunMeta{TraceID: "u1", Metered: false},
		Ops:     []trace.OpStep{opAt("main", "r/a", "main.gno", 1, 0)},
	}
	d := Diagnose(in)
	if d.Gas.Metered || d.Gas.TotalGas != 0 || len(d.Gas.HotOps) != 0 {
		t.Fatalf("unmetered gas=%+v", d.Gas)
	}
	if !strings.Contains(strings.Join(d.Observations, " "), "No gas meter ran") {
		t.Fatalf("observations must say no meter ran: %v", d.Observations)
	}
	sawMeta := false
	for _, ref := range d.Evidence {
		if ref.Kind == "gas-meta" && ref.GasMeasurement == MeasurementUnmetered && ref.Gas == nil {
			sawMeta = true
		}
		if ref.Kind == "operation" && ref.Gas != nil {
			t.Fatalf("unmetered diagnosis cites operation gas: %+v", ref)
		}
	}
	if !sawMeta {
		t.Fatalf("no unmetered gas-meta evidence: %+v", d.Evidence)
	}
}

// Out of gas is a distinct failure type with a measured-total evidence ref.
func TestDiagnoseOutOfGas(t *testing.T) {
	in := DiagnosisInput{
		TraceID: "oog",
		Meta:    trace.RunMeta{TraceID: "oog", Metered: true, GasUsed: 5000, GasLimit: 4000, OutOfGas: true},
		Ops:     []trace.OpStep{opAt("spin", "r/a", "main.gno", 7, 5000)},
	}
	d := Diagnose(in)
	if !d.Failed || d.FailureType != "out-of-gas" {
		t.Fatalf("diagnosis=%+v", d)
	}
	saw := false
	for _, ref := range d.Evidence {
		if ref.Kind == "failure" && ref.Gas != nil && *ref.Gas == 5000 && ref.GasMeasurement == MeasurementMeta {
			saw = true
		}
	}
	if !saw {
		t.Fatalf("no measured gas-total evidence: %+v", d.Evidence)
	}
}

// Every suggestion is labelled as a recommendation and has real basis
// evidence. A panic suggestion points at the last operation and quotes the real
// source line.
func TestSuggestFixesGroundedAndLabelled(t *testing.T) {
	in := failedInput()
	res := SuggestFixes(in)
	if len(res.Suggestions) == 0 {
		t.Fatal("no suggestions for a failed run")
	}
	sawPanic := false
	for _, s := range res.Suggestions {
		if s.Label != fixLabel || s.Confidence != "recommendation" {
			t.Fatalf("suggestion not labelled: %+v", s)
		}
		if strings.Contains(strings.ToLower(s.Recommendation), "verified fix") && !strings.Contains(s.Recommendation, "not a verified fix") {
			t.Fatalf("suggestion claims a verified fix: %q", s.Recommendation)
		}
		if len(s.Basis) == 0 {
			t.Fatalf("suggestion without basis: %+v", s)
		}
		for _, ref := range s.Basis {
			if ref.TraceID != "fail1" {
				t.Fatalf("basis trace id=%q", ref.TraceID)
			}
			if ref.OperationIndex != nil {
				idx := *ref.OperationIndex
				if idx < 0 || idx >= len(in.Ops) {
					t.Fatalf("basis op index %d out of range", idx)
				}
			}
			if ref.SourceLine != "" && ref.SourceLine != "Total = Total + 1" {
				t.Fatalf("source line is not the recorded line: %q", ref.SourceLine)
			}
		}
		if s.Title == "Panic location" {
			sawPanic = true
			if !strings.Contains(s.Recommendation, "boom") {
				t.Fatalf("panic suggestion=%q", s.Recommendation)
			}
			basis := s.Basis[0]
			if basis.OperationIndex == nil || *basis.OperationIndex != len(in.Ops)-1 {
				t.Fatalf("panic basis op=%+v", basis)
			}
			if basis.SourceLine != "Total = Total + 1" {
				t.Fatalf("panic basis source line=%q", basis.SourceLine)
			}
		}
	}
	if !sawPanic {
		t.Fatalf("no panic suggestion: %+v", res.Suggestions)
	}
}

// A source line is omitted, never invented, when the source is not available.
func TestSuggestFixesNoInventedSourceLine(t *testing.T) {
	in := failedInput()
	in.Sources = nil
	res := SuggestFixes(in)
	for _, s := range res.Suggestions {
		for _, ref := range s.Basis {
			if ref.SourceLine != "" {
				t.Fatalf("invented source line without sources: %+v", ref)
			}
		}
	}
}

// An unmetered trace gets a measure-first suggestion and no gas optimisation.
func TestSuggestFixesUnmetered(t *testing.T) {
	in := DiagnosisInput{
		TraceID: "u2",
		Meta:    trace.RunMeta{TraceID: "u2", Metered: false},
		Ops:     []trace.OpStep{opAt("main", "r/a", "main.gno", 1, 0)},
	}
	res := SuggestFixes(in)
	if len(res.Suggestions) != 1 {
		t.Fatalf("suggestions=%+v", res.Suggestions)
	}
	s := res.Suggestions[0]
	if s.Title != "Measure gas before tuning" {
		t.Fatalf("title=%q", s.Title)
	}
	if len(s.Basis) != 1 || s.Basis[0].GasMeasurement != MeasurementUnmetered || s.Basis[0].Gas != nil {
		t.Fatalf("basis=%+v", s.Basis)
	}
}

// Out-of-gas suggestion cites the measured limit and the top gas operation.
func TestSuggestFixesOutOfGas(t *testing.T) {
	in := DiagnosisInput{
		TraceID: "o2",
		Meta:    trace.RunMeta{TraceID: "o2", Metered: true, GasUsed: 5000, GasLimit: 4000, OutOfGas: true},
		Ops:     []trace.OpStep{opAt("spin", "r/a", "main.gno", 7, 5000)},
	}
	res := SuggestFixes(in)
	saw := false
	for _, s := range res.Suggestions {
		if s.Title == "Out-of-gas failure" {
			saw = true
			if !strings.Contains(s.Recommendation, "5000") || !strings.Contains(s.Recommendation, "4000") {
				t.Fatalf("recommendation=%q", s.Recommendation)
			}
			if len(s.Basis) < 2 || s.Basis[0].Gas == nil || *s.Basis[0].Gas != 5000 {
				t.Fatalf("basis=%+v", s.Basis)
			}
		}
	}
	if !saw {
		t.Fatalf("no out-of-gas suggestion: %+v", res.Suggestions)
	}
}

// With no trace data and no source, no suggestion is invented.
func TestSuggestFixesEmptyInput(t *testing.T) {
	res := SuggestFixes(DiagnosisInput{TraceID: "empty"})
	if len(res.Suggestions) != 0 || len(res.Evidence) != 0 {
		t.Fatalf("empty input produced suggestions: %+v", res)
	}
	if !strings.Contains(res.Note, "No evidence-based suggestion") {
		t.Fatalf("note=%q", res.Note)
	}
}

// Heuristic source warnings, when present, become a labelled heuristic
// suggestion with the real file:line and source line.
func TestSuggestFixesHeuristicSourceFinding(t *testing.T) {
	in := DiagnosisInput{
		TraceID: "src1",
		Meta:    trace.RunMeta{TraceID: "src1", Metered: false},
		Sources: map[string]map[string]string{
			"gno.land/r/demo/board": {"board.gno": "package board\n\nvar Count int\n\nfunc Bump(cur realm) {\n\tCount = Count + 1\n}\n"},
		},
	}
	res := SuggestFixes(in)
	saw := false
	for _, s := range res.Suggestions {
		if s.Title == "Review heuristic source warnings" {
			saw = true
			basis := s.Basis[0]
			if basis.Confidence != "heuristic" || basis.Rule != RuleMissingOriginCheck || basis.Line != 6 {
				t.Fatalf("heuristic basis=%+v", basis)
			}
			if basis.SourceLine != "Count = Count + 1" {
				t.Fatalf("source line=%q", basis.SourceLine)
			}
			if !strings.Contains(s.Recommendation, "not confirmed") {
				t.Fatalf("recommendation must not call heuristics confirmed: %q", s.Recommendation)
			}
		}
	}
	if !saw {
		t.Fatalf("no heuristic suggestion: %+v", res.Suggestions)
	}
}
