package analysis

import (
	"fmt"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func enterSeq(fns ...string) []trace.CallEvent {
	out := make([]trace.CallEvent, 0, len(fns)*2)
	seq := 0
	for i, fn := range fns {
		out = append(out, trace.CallEvent{
			Seq: seq, Kind: "enter", Depth: i, Function: fn,
			Realm: "gno.land/r/demo/app", File: "main.gno", Line: uint64(10 + i),
			CallerFunc: "main",
		})
		seq++
	}
	for i := len(fns) - 1; i >= 0; i-- {
		out = append(out, trace.CallEvent{
			Seq: seq, Kind: "exit", Depth: i, Function: fns[i],
			Realm: "gno.land/r/demo/app", File: "main.gno", Line: uint64(10 + i),
		})
		seq++
	}
	return out
}

func TestCompareCallsIdentical(t *testing.T) {
	calls := enterSeq("main", "bump", "bump")
	r := CompareCalls(calls, calls)
	if r.CallsA != 3 || r.CallsB != 3 || r.Same != 3 {
		t.Fatalf("identical calls: %+v", r)
	}
	if r.Inserted != 0 || r.Removed != 0 || r.Changed != 0 || r.FirstDivergence != -1 {
		t.Fatalf("identical calls must have no difference: %+v", r)
	}
	if r.Strategy != "exact" {
		t.Fatalf("strategy=%q", r.Strategy)
	}
}

func TestCompareCallsInsertAndRemove(t *testing.T) {
	a := enterSeq("main", "bump")
	b := enterSeq("main", "audit", "bump")
	r := CompareCalls(a, b)
	// The inserted call shifts `bump` one level deeper, so the matched bump
	// pair is reported as changed (depth and location), not only inserted.
	if r.CallsA != 2 || r.CallsB != 3 || r.Same != 1 || r.Inserted != 1 || r.Removed != 0 || r.Changed != 1 {
		t.Fatalf("insert case: %+v", r)
	}
	if r.FirstDivergence != 1 {
		t.Fatalf("first divergence=%d, want 1", r.FirstDivergence)
	}
	found := false
	for _, row := range r.Rows {
		if row.Kind == "inserted" && row.B != nil && row.B.Function == "audit" {
			found = true
		}
	}
	if !found {
		t.Fatalf("inserted row missing: %+v", r.Rows)
	}

	back := CompareCalls(b, a)
	if back.Removed != 1 || back.Inserted != 0 || back.Same != 1 || back.Changed != 1 {
		t.Fatalf("reverse case: %+v", back)
	}
}

// The same function in another realm is a changed call, not a removal and an
// insertion.
func TestCompareCallsChangedRealmAndCaller(t *testing.T) {
	a := enterSeq("main", "Deposit")
	b := enterSeq("main", "Deposit")
	b[1].Realm = "gno.land/r/demo/other"
	b[1].CallerLine = 99
	r := CompareCalls(a, b)
	if r.Same != 1 || r.Changed != 1 || r.Inserted != 0 || r.Removed != 0 {
		t.Fatalf("changed case: %+v", r)
	}
	if r.FirstDivergence != 1 {
		t.Fatalf("first divergence=%d, want 1", r.FirstDivergence)
	}
	var fields []string
	for _, row := range r.Rows {
		if row.Kind == "changed" {
			fields = row.Fields
		}
	}
	if len(fields) != 2 || fields[0] != "realm" || fields[1] != "caller" {
		t.Fatalf("changed fields=%v, want [realm caller]", fields)
	}
}

// Exits are implied by entries and are not counted as calls.
func TestCompareCallsIgnoresExits(t *testing.T) {
	a := enterSeq("main", "bump")
	r := CompareCalls(a, a)
	if r.CallsA != 2 {
		t.Fatalf("exits counted as calls: %+v", r)
	}
}

// Empty records compare equal and report no divergence.
func TestCompareCallsEmpty(t *testing.T) {
	r := CompareCalls(nil, nil)
	if r.CallsA != 0 || r.CallsB != 0 || r.FirstDivergence != -1 || len(r.Rows) != 0 {
		t.Fatalf("empty compare: %+v", r)
	}
}

// Rows are capped and the report says it was truncated.
func TestCompareCallsRowsTruncated(t *testing.T) {
	a := enterSeq("main")
	fns := []string{"main"}
	for i := 0; i < maxCallRows+50; i++ {
		fns = append(fns, fmt.Sprintf("f%d", i))
	}
	b := enterSeq(fns...)
	r := CompareCalls(a, b)
	if !r.Truncated {
		t.Fatal("row cap must set truncated")
	}
	if len(r.Rows) != maxCallRows {
		t.Fatalf("rows=%d, want %d", len(r.Rows), maxCallRows)
	}
	if r.Inserted != maxCallRows+50 {
		t.Fatalf("inserted=%d, want %d", r.Inserted, maxCallRows+50)
	}
}

// A call record above the exact-table budget uses the windowed strategy.
func TestCompareCallsWindowedStrategy(t *testing.T) {
	n := 5001 // 5001*5001 > callExactCellLimit
	fns := make([]string, n)
	for i := range fns {
		fns[i] = fmt.Sprintf("f%d", i%7)
	}
	events := make([]trace.CallEvent, 0, n)
	for i, fn := range fns {
		events = append(events, trace.CallEvent{Seq: i, Kind: "enter", Function: fn, Realm: "r/a", Depth: 1})
	}
	r := CompareCalls(events, events)
	if r.Strategy != "windowed" {
		t.Fatalf("strategy=%q, want windowed", r.Strategy)
	}
	if r.Same != n || r.Inserted != 0 || r.Removed != 0 {
		t.Fatalf("windowed compare: %+v", r)
	}
}

// Call records above the hard limit are not aligned at all, and the report
// says so instead of claiming a row difference.
func TestCompareCallsTooLarge(t *testing.T) {
	n := maxComparedCalls + 1
	events := make([]trace.CallEvent, n)
	for i := range events {
		events[i] = trace.CallEvent{Seq: i, Kind: "enter", Function: "f", Realm: "r/a"}
	}
	r := CompareCalls(events, nil)
	if r.Strategy != "too-large" {
		t.Fatalf("strategy=%q", r.Strategy)
	}
	if r.Removed != n || len(r.Rows) != 0 {
		t.Fatalf("too-large report: %+v", r)
	}
}
