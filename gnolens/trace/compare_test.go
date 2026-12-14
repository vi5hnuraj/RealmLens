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

func makeOps(n int) []OpStep {
	steps := make([]OpStep, n)
	for i := range steps {
		steps[i] = OpStep{Op: "OpAdd", File: "a.gno", Line: uint64(i + 1), Stack: 1}
	}
	return steps
}

// A 9000-step run used to fall back to a digest. It is now compared exactly.
func TestCompareLongSequencesAreExact(t *testing.T) {
	report := CompareOps(makeOps(9000), makeOps(9000))
	if report.DigestOnly {
		t.Fatal("9000 steps must not use the digest path")
	}
	if report.Strategy != "exact" {
		t.Fatalf("strategy = %q, want exact", report.Strategy)
	}
	if report.Rows == nil {
		t.Fatal("rows must be a list, not null")
	}
	if report.Same != 9000 {
		t.Fatalf("same = %d, want 9000", report.Same)
	}
	if !report.Truncated {
		t.Fatal("rows above the display cap must be reported as truncated")
	}
}

func TestCompareLongSequencesCountOneInsertion(t *testing.T) {
	a := makeOps(12000)
	b := make([]OpStep, 0, 12001)
	b = append(b, a[:6000]...)
	b = append(b, OpStep{Op: "OpCall", File: "a.gno", Line: 6000, Stack: 1})
	b = append(b, a[6000:]...)

	report := CompareOps(a, b)
	if report.DigestOnly {
		t.Fatal("12000 steps must be compared, not digested")
	}
	if report.Strategy != "windowed" {
		t.Fatalf("strategy = %q, want windowed", report.Strategy)
	}
	if report.Inserted != 1 || report.Removed != 0 {
		t.Fatalf("inserted = %d, removed = %d, want 1 and 0", report.Inserted, report.Removed)
	}
	if report.Same != 12000 {
		t.Fatalf("same = %d, want 12000", report.Same)
	}
	if report.FirstDivergence != 6000 {
		t.Fatalf("first divergence = %d, want 6000", report.FirstDivergence)
	}
}

func TestCompareLongSequencesCountOneRemoval(t *testing.T) {
	// Same opcode and same location everywhere, so a removal is the only
	// difference the comparison can see.
	uniform := func(n int) []OpStep {
		steps := make([]OpStep, n)
		for i := range steps {
			steps[i] = OpStep{Op: "OpAdd", File: "a.gno", Line: 1, Stack: 1}
		}
		return steps
	}
	a := uniform(12000)
	b := append(append([]OpStep{}, a[:6000]...), a[6001:]...)

	report := CompareOps(a, b)
	if report.Inserted != 0 || report.Removed != 1 {
		t.Fatalf("inserted = %d, removed = %d, want 0 and 1", report.Inserted, report.Removed)
	}
	if report.Same != 11999 {
		t.Fatalf("same = %d, want 11999", report.Same)
	}
}

// A run above the hard cap still gets a digest, and says so.
func TestCompareDigestOnlyAboveHardCap(t *testing.T) {
	n := maxCompareOps + 1
	report := CompareOps(makeOps(n), makeOps(n))
	if !report.DigestOnly {
		t.Fatal("a run above the hard cap must use the digest path")
	}
	if report.Strategy != "digest" {
		t.Fatalf("strategy = %q, want digest", report.Strategy)
	}
	if report.Same != n {
		t.Fatalf("same = %d, want %d", report.Same, n)
	}
}

func BenchmarkCompareWindowed20000(b *testing.B) {
	a := makeOps(20000)
	c := makeOps(20000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = CompareOps(a, c)
	}
}

func BenchmarkCompareWindowed100000(b *testing.B) {
	a := makeOps(100000)
	c := makeOps(100000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = CompareOps(a, c)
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
