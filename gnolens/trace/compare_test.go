package trace

import "testing"

func op(name string, line uint64, stack int, gas int64) OpStep {
	return OpStep{Op: name, File: "main.gno", Line: line, Function: "main", Stack: stack, Gas: gas}
}

func TestCompareOpsIdentical(t *testing.T) {
	a := []OpStep{op("OpBody", 1, 1, 0), op("OpEval", 2, 1, 0)}
	report := CompareOps(a, a)
	if report.Changed != 0 || report.Inserted != 0 || report.Removed != 0 {
		t.Fatalf("identical records reported as different: %+v", report)
	}
	if report.FirstDivergence != -1 {
		t.Fatalf("first divergence = %d, want -1", report.FirstDivergence)
	}
}

func TestCompareOpsDetectsInsertion(t *testing.T) {
	a := []OpStep{op("OpBody", 1, 1, 0), op("OpEval", 2, 1, 0), op("OpCall", 3, 2, 0)}
	b := []OpStep{op("OpBody", 1, 1, 0), op("OpAssign", 9, 1, 0), op("OpEval", 2, 1, 0), op("OpCall", 3, 2, 0)}
	report := CompareOps(a, b)
	if report.Inserted != 1 || report.Removed != 0 {
		t.Fatalf("insertion not detected: %+v", report)
	}
	if report.FirstDivergence != 1 {
		t.Fatalf("first divergence = %d, want 1", report.FirstDivergence)
	}
}

func TestCompareOpsDetectsChangedLine(t *testing.T) {
	a := []OpStep{op("OpBody", 1, 1, 0), op("OpCall", 3, 2, 0)}
	b := []OpStep{op("OpBody", 1, 1, 0), op("OpCall", 7, 2, 0)}
	report := CompareOps(a, b)
	if report.Changed != 1 {
		t.Fatalf("changed line not detected: %+v", report)
	}
	if report.FirstChange == nil || len(report.FirstChange.Fields) != 1 || report.FirstChange.Fields[0] != "location" {
		t.Fatalf("first change wrong: %+v", report.FirstChange)
	}
}

func TestCompareOpsGasOnlyWhenBothMetered(t *testing.T) {
	a := []OpStep{op("OpBody", 1, 1, 10)}
	b := []OpStep{op("OpBody", 1, 1, 0)}
	if report := CompareOps(a, b); report.GasComparable || report.Changed != 0 {
		t.Fatalf("unmetered gas must not count as a difference: %+v", report)
	}

	c := []OpStep{op("OpBody", 1, 1, 5), op("OpEval", 2, 1, 9)}
	d := []OpStep{op("OpBody", 1, 1, 5), op("OpEval", 2, 1, 12)}
	report := CompareOps(c, d)
	if !report.GasComparable || report.Changed != 1 {
		t.Fatalf("metered gas difference missed: %+v", report)
	}
}

func TestCompareStateReportsOnlyRealDifferences(t *testing.T) {
	a := StateDiff{Realm: "r/a", Changes: []StateChange{
		{Name: "Same", Before: "0", After: "1", Kind: "changed"},
		{Name: "OnlyA", Before: "0", After: "1", Kind: "changed"},
		{Name: "Moved", Before: "0", After: "1", Kind: "changed"},
	}}
	b := StateDiff{Realm: "r/a", Changes: []StateChange{
		{Name: "Same", Before: "0", After: "1", Kind: "changed"},
		{Name: "OnlyB", Before: "0", After: "2", Kind: "changed"},
		{Name: "Moved", Before: "0", After: "5", Kind: "changed"},
	}}
	got := CompareState(a, b)
	byName := map[string]StateChange{}
	for _, change := range got {
		byName[change.Name] = change
	}
	if _, ok := byName["Same"]; ok {
		t.Fatal("identical change reported")
	}
	if byName["Moved"].Kind != "differs" {
		t.Fatalf("Moved = %+v, want differs", byName["Moved"])
	}
	if byName["OnlyA"].Kind != "only-in-a" || byName["OnlyB"].Kind != "only-in-b" {
		t.Fatalf("one-sided changes wrong: %+v", got)
	}
}

func TestCompareRowsAndFirstChange(t *testing.T) {
	a := []OpStep{
		{Op: "OpCall", File: "a.gno", Line: 1, Function: "A", Stack: 1},
		{Op: "OpAdd", File: "a.gno", Line: 2, Function: "A", Stack: 1},
		{Op: "OpReturn", File: "a.gno", Line: 3, Function: "A", Stack: 1},
	}
	b := []OpStep{
		{Op: "OpCall", File: "a.gno", Line: 1, Function: "A", Stack: 1},
		{Op: "OpAdd", File: "a.gno", Line: 9, Function: "A", Stack: 1},
		{Op: "OpReturn", File: "a.gno", Line: 3, Function: "A", Stack: 1},
	}
	report := CompareOps(a, b)
	if len(report.Rows) != 3 {
		t.Fatalf("rows = %d, want 3", len(report.Rows))
	}
	if report.Rows[1].Kind != "changed" {
		t.Fatalf("row 1 kind = %q, want changed", report.Rows[1].Kind)
	}
	if report.FirstDivergence != 1 || report.FirstChange == nil {
		t.Fatalf("first divergence = %d, change = %v", report.FirstDivergence, report.FirstChange)
	}
	if report.DigestOnly {
		t.Fatal("small sequences must not use the digest path")
	}
}

func TestCompareDigestOnlyForHugeSequences(t *testing.T) {
	makeSteps := func(n int) []OpStep {
		steps := make([]OpStep, n)
		for i := range steps {
			steps[i] = OpStep{Op: "OpAdd", File: "a.gno", Line: 1, Stack: 1}
		}
		return steps
	}
	report := CompareOps(makeSteps(9000), makeSteps(9000))
	if !report.DigestOnly {
		t.Fatal("9000 steps must use the digest path")
	}
	if report.Rows == nil {
		t.Fatal("rows must be an empty list, not null")
	}
	if report.Same != 9000 {
		t.Fatalf("same = %d, want 9000", report.Same)
	}
}

func TestCompareTrailingTailSetsDivergence(t *testing.T) {
	a := []OpStep{
		{Op: "OpCall", File: "a.gno", Line: 1, Stack: 1},
		{Op: "OpReturn", File: "a.gno", Line: 2, Stack: 1},
	}
	b := append(append([]OpStep{}, a...),
		OpStep{Op: "OpAdd", File: "a.gno", Line: 3, Stack: 1},
		OpStep{Op: "OpReturn", File: "a.gno", Line: 4, Stack: 1},
	)
	report := CompareOps(a, b)
	if report.Inserted != 2 || report.Removed != 0 {
		t.Fatalf("inserted = %d, removed = %d", report.Inserted, report.Removed)
	}
	if report.FirstDivergence != len(a) {
		t.Fatalf("first divergence = %d, want %d", report.FirstDivergence, len(a))
	}
}
