package analysis

import (
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

// An old failing trace with no run metadata is still diagnosed from the error
// text recorded in its trace tree, and the report says where that text came
// from.
func TestDiagnoseLegacyErrorText(t *testing.T) {
	in := DiagnosisInput{
		TraceID:       "legacy1",
		LegacyError:   "campaign vault is short by 10",
		HasErrorState: true,
	}
	d := Diagnose(in)
	if !d.Failed || d.FailureType != "panic" || d.Panic != "campaign vault is short by 10" {
		t.Fatalf("diagnosis=%+v", d)
	}
	if !strings.Contains(d.Summary, "campaign vault is short by 10") {
		t.Fatalf("summary=%q", d.Summary)
	}
	joined := strings.Join(d.Observations, " ")
	if !strings.Contains(joined, "error node") || !strings.Contains(joined, "no run metadata") {
		t.Fatalf("observations=%v", d.Observations)
	}
	sawFailure := false
	for _, ref := range d.Evidence {
		if ref.Kind == "operation" && ref.Gas != nil {
			t.Fatalf("old trace without ops must not cite operation gas: %+v", ref)
		}
		if ref.Kind == "failure" && strings.Contains(ref.Note, "error node") && ref.Confidence == "confirmed" {
			sawFailure = true
		}
	}
	if !sawFailure {
		t.Fatalf("no legacy failure evidence: %+v", d.Evidence)
	}
}

// A legacy panic with no operation record still gets a labelled suggestion,
// grounded in the recorded error text, and it never invents a file location.
func TestSuggestFixesLegacyErrorText(t *testing.T) {
	res := SuggestFixes(DiagnosisInput{
		TraceID:       "legacy2",
		LegacyError:   "campaign vault is short by 10",
		HasErrorState: true,
	})
	if len(res.Suggestions) == 0 {
		t.Fatal("no suggestion for legacy failing trace")
	}
	saw := false
	for _, s := range res.Suggestions {
		if s.Label != fixLabel || len(s.Basis) == 0 {
			t.Fatalf("bad suggestion: %+v", s)
		}
		if s.Title == "Panic without operation record" {
			saw = true
			if !strings.Contains(s.Recommendation, "campaign vault is short by 10") {
				t.Fatalf("recommendation=%q", s.Recommendation)
			}
			basis := s.Basis[0]
			if basis.OperationIndex != nil || basis.File != "" || basis.Line != 0 {
				t.Fatalf("legacy basis invented a location: %+v", basis)
			}
			if !strings.Contains(basis.Note, "error node") {
				t.Fatalf("legacy basis note=%q", basis.Note)
			}
		}
	}
	if !saw {
		t.Fatalf("no legacy panic suggestion: %+v", res.Suggestions)
	}
}

// A legacy trace with an error state file but no text at all is reported as a
// failure with an explicit "error" type, and asks for a re-run instead of
// guessing a message.
func TestDiagnoseLegacyErrorStateOnly(t *testing.T) {
	in := DiagnosisInput{TraceID: "legacy3", HasErrorState: true}
	d := Diagnose(in)
	if !d.Failed || d.FailureType != "error" || d.Panic != "" {
		t.Fatalf("diagnosis=%+v", d)
	}
	if !strings.Contains(d.Summary, "error state dump") {
		t.Fatalf("summary=%q", d.Summary)
	}
	saw := false
	for _, ref := range d.Evidence {
		if ref.Kind == "failure" && ref.Confidence == "confirmed" && strings.Contains(ref.Note, "error state file exists") {
			saw = true
		}
	}
	if !saw {
		t.Fatalf("no error-state evidence: %+v", d.Evidence)
	}

	res := SuggestFixes(in)
	if len(res.Suggestions) != 1 || res.Suggestions[0].Title != "Legacy failing trace without error text" {
		t.Fatalf("suggestions=%+v", res.Suggestions)
	}
	basis := res.Suggestions[0].Basis[0]
	if basis.Kind != "failure" || basis.OperationIndex != nil || basis.File != "" {
		t.Fatalf("basis=%+v", basis)
	}
}

// A successful trace with no error state and no panic stays a success.
func TestDiagnoseNoFailureWithoutErrorState(t *testing.T) {
	d := Diagnose(DiagnosisInput{
		TraceID: "ok-legacy",
		Meta:    trace.RunMeta{TraceID: "ok-legacy", Metered: false},
		Ops:     []trace.OpStep{opAt("main", "r/a", "main.gno", 1, 0)},
	})
	if d.Failed || d.FailureType != "none" {
		t.Fatalf("diagnosis=%+v", d)
	}
	if len(SuggestFixes(DiagnosisInput{TraceID: "ok-legacy"}).Suggestions) != 0 {
		t.Fatal("successful empty trace produced failure suggestions")
	}
}
