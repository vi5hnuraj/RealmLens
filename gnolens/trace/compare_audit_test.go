package trace

import "testing"

// These tests compare the reported counts against sequences whose edit script
// is known by hand. Each case states the ground truth next to the assertion.

// opsOf builds steps that differ only in opcode, so an aligned pair is equal
// exactly when the opcode is equal. Location changes have their own test.
func opsOf(names ...string) []OpStep {
	steps := make([]OpStep, len(names))
	for i, name := range names {
		steps[i] = OpStep{Op: name, File: "a.gno", Line: 1, Function: "main", Stack: 1}
	}
	return steps
}

// A = [A B C D E F], B = [A X B C Y D F]:
// two insertions (X, Y) and one deletion (E), five common operations.
func TestCompareMultipleInsertionsAndDeletions(t *testing.T) {
	a := opsOf("A", "B", "C", "D", "E", "F")
	b := opsOf("A", "X", "B", "C", "Y", "D", "F")

	report := CompareOps(a, b)
	if report.Inserted != 2 || report.Removed != 1 || report.Changed != 0 {
		t.Fatalf("inserted=%d removed=%d changed=%d, want 2/1/0",
			report.Inserted, report.Removed, report.Changed)
	}
	if report.Same != 5 {
		t.Fatalf("same=%d, want 5", report.Same)
	}
	if report.StepsA != 6 || report.StepsB != 7 {
		t.Fatalf("steps=%d/%d, want 6/7", report.StepsA, report.StepsB)
	}
	// Every operation is accounted for exactly once on its own side.
	if report.Same+report.Removed+report.Changed != report.StepsA {
		t.Fatalf("A accounting: %d+%d+%d != %d",
			report.Same, report.Removed, report.Changed, report.StepsA)
	}
	if report.Same+report.Inserted+report.Changed != report.StepsB {
		t.Fatalf("B accounting: %d+%d+%d != %d",
			report.Same, report.Inserted, report.Changed, report.StepsB)
	}
	if report.FirstDivergence != 1 {
		t.Fatalf("first divergence=%d, want 1", report.FirstDivergence)
	}

	var removed, inserted, same int
	for _, row := range report.Rows {
		switch row.Kind {
		case "removed":
			removed++
			if row.A == nil || row.B != nil {
				t.Fatalf("removed row carries the wrong sides: %+v", row)
			}
		case "inserted":
			inserted++
			if row.B == nil || row.A != nil {
				t.Fatalf("inserted row carries the wrong sides: %+v", row)
			}
		case "same":
			same++
			if row.A == nil || row.B == nil {
				t.Fatalf("same row needs both sides: %+v", row)
			}
		default:
			t.Fatalf("unexpected row kind %q", row.Kind)
		}
	}
	if removed != 1 || inserted != 2 || same != 5 {
		t.Fatalf("rows removed=%d inserted=%d same=%d, want 1/2/5", removed, inserted, same)
	}
	if removed+inserted+same != len(report.Rows) {
		t.Fatalf("row count %d does not equal %d", len(report.Rows), removed+inserted+same)
	}
}

// A = [A B C D], B = [A C B D]: a reorder costs one insertion and one
// deletion, with three operations still aligned.
func TestCompareReorderedOperations(t *testing.T) {
	report := CompareOps(opsOf("A", "B", "C", "D"), opsOf("A", "C", "B", "D"))
	if report.Inserted != 1 || report.Removed != 1 {
		t.Fatalf("inserted=%d removed=%d, want 1/1", report.Inserted, report.Removed)
	}
	if report.Same != 3 || report.Changed != 0 {
		t.Fatalf("same=%d changed=%d, want 3/0", report.Same, report.Changed)
	}
	// The alignment keeps A, C and D. B is the operation that moves, so the
	// first divergence is reported at B's position in A.
	if report.FirstDivergence != 2 {
		t.Fatalf("first divergence=%d, want 2", report.FirstDivergence)
	}
}

// A = [X X X Y Y], B = [X Y]: three operations are only in A, two stay aligned.
func TestCompareRepeatedIdenticalOperations(t *testing.T) {
	report := CompareOps(opsOf("X", "X", "X", "Y", "Y"), opsOf("X", "Y"))
	if report.Removed != 3 || report.Inserted != 0 || report.Same != 2 {
		t.Fatalf("removed=%d inserted=%d same=%d, want 3/0/2",
			report.Removed, report.Inserted, report.Same)
	}
	// Repeating an opcode must not be reported as a changed operation.
	if report.Changed != 0 {
		t.Fatalf("changed=%d, want 0", report.Changed)
	}
	// The alignment keeps the last X and the Y; the first two X steps are the
	// first extra operations, at A index 2, and the trailing X follows them.
	if report.FirstDivergence != 4 {
		t.Fatalf("first divergence=%d, want 4", report.FirstDivergence)
	}
}

// 100k identical operations: above the exact cell budget, so the windowed
// strategy runs, and it must align every pair.
func TestCompare100kIdenticalWindowed(t *testing.T) {
	a := makeOps(100_000)
	b := makeOps(100_000)

	report := CompareOps(a, b)
	if report.Strategy != "windowed" {
		t.Fatalf("strategy=%q, want windowed", report.Strategy)
	}
	if report.DigestOnly {
		t.Fatal("100k operations must be compared, not digested")
	}
	if report.Same != 100_000 || report.Inserted != 0 || report.Removed != 0 || report.Changed != 0 {
		t.Fatalf("same=%d inserted=%d removed=%d changed=%d, want 100000/0/0/0",
			report.Same, report.Inserted, report.Removed, report.Changed)
	}
	if report.FirstDivergence != -1 {
		t.Fatalf("first divergence=%d, want -1", report.FirstDivergence)
	}
	if len(report.Rows) == 0 || !report.Truncated {
		t.Fatalf("rows=%d truncated=%v, want a truncated non-empty view",
			len(report.Rows), report.Truncated)
	}
}

// 100k operations with one inserted opcode in the middle keeps the alignment.
func TestCompare100kOneInsertionWindowed(t *testing.T) {
	a := makeOps(100_000)
	b := make([]OpStep, 0, len(a)+1)
	b = append(b, a[:50_000]...)
	b = append(b, OpStep{Op: "OpCall", File: "a.gno", Line: 50_000, Stack: 1})
	b = append(b, a[50_000:]...)

	report := CompareOps(a, b)
	if report.Inserted != 1 || report.Removed != 0 || report.Changed != 0 {
		t.Fatalf("inserted=%d removed=%d changed=%d, want 1/0/0",
			report.Inserted, report.Removed, report.Changed)
	}
	if report.Same != 100_000 {
		t.Fatalf("same=%d, want 100000", report.Same)
	}
	if report.FirstDivergence != 50_000 {
		t.Fatalf("first divergence=%d, want 50000", report.FirstDivergence)
	}
}

// Above the hard cap the sequences are not aligned at all. A real difference
// must still be reported, and the report must say it is digest-only.
func TestCompareDigestOnlyDetectsDifference(t *testing.T) {
	a := makeOps(maxCompareOps + 1)
	b := append([]OpStep{}, a...)
	b[1_000].Op = "OpCall"

	report := CompareOps(a, b)
	if !report.DigestOnly || report.Strategy != "digest" {
		t.Fatalf("digestOnly=%v strategy=%q, want true/digest", report.DigestOnly, report.Strategy)
	}
	if report.Changed != 1 || report.Same != 0 {
		t.Fatalf("changed=%d same=%d, want 1/0", report.Changed, report.Same)
	}
	if report.FirstDivergence != 0 {
		t.Fatalf("first divergence=%d, want 0", report.FirstDivergence)
	}
	if len(report.Rows) != 0 {
		t.Fatalf("rows=%d, want no rows for a digest-only report", len(report.Rows))
	}
}
