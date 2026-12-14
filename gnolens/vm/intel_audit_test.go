package vm

import (
	"path/filepath"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

// countNodes walks one rendered tree and returns its node count and notes.
func countNodes(v trace.Value) (int, []string) {
	n := 1
	notes := []string{}
	if v.Note != "" {
		notes = append(notes, v.Note)
	}
	for _, child := range v.Children {
		cn, cnotes := countNodes(child)
		n += cn
		notes = append(notes, cnotes...)
	}
	return n, notes
}

func hasNote(notes []string, want string) bool {
	for _, note := range notes {
		if note == want {
			return true
		}
	}
	return false
}

// A metered run must attach a real cumulative reading to its operations: every
// step is a measurement, the meter never counts backwards, and the last reading
// is a positive cost.
func TestMeteredOpsCarryCumulativeGas(t *testing.T) {
	res, out := runOpts(t, Options{
		PkgDir:   filepath.Join("..", "testdata", "execpanic"),
		PkgPath:  "gno.land/r/demo/execpanic",
		TxID:     "txopgas",
		Ops:      true,
		Metered:  true,
		GasLimit: 20_000_000,
	})
	if res.Err == "" {
		t.Fatal("fixture should panic")
	}

	steps, err := trace.LoadOps(filepath.Join(out,
		trace.OpsFileName("txopgas", 0, "gno.land~r~demo~execpanic")))
	if err != nil {
		t.Fatalf("load ops: %v", err)
	}
	if len(steps) < 2 {
		t.Fatalf("ops=%d, want a per-operation record", len(steps))
	}

	previous := int64(-1)
	for i, step := range steps {
		if step.Gas < 0 {
			t.Fatalf("step %d has negative gas %d", i, step.Gas)
		}
		if step.Gas < previous {
			t.Fatalf("step %d gas %d is below the previous reading %d", i, step.Gas, previous)
		}
		previous = step.Gas
	}
	if steps[len(steps)-1].Gas <= 0 {
		t.Fatalf("last metered reading is %d, want a positive cost", steps[len(steps)-1].Gas)
	}
	if res.GasUsed <= 0 || res.GasUsed < steps[len(steps)-1].Gas {
		t.Fatalf("run gas %d is below the last step reading %d", res.GasUsed, steps[len(steps)-1].Gas)
	}
}

// Without a meter every operation reading is zero, and the run says the meter
// was absent, so the zeros are not read as a cost.
func TestUnmeteredOpsReadZeroWithNoMeter(t *testing.T) {
	res, out := runOpts(t, Options{
		PkgDir:  filepath.Join("..", "testdata", "execpanic"),
		PkgPath: "gno.land/r/demo/execpanic",
		TxID:    "txopunmetered",
		Ops:     true,
	})
	if res.Metered {
		t.Fatal("run without -meter must not report a meter")
	}

	steps, err := trace.LoadOps(filepath.Join(out,
		trace.OpsFileName("txopunmetered", 0, "gno.land~r~demo~execpanic")))
	if err != nil {
		t.Fatalf("load ops: %v", err)
	}
	if len(steps) == 0 {
		t.Fatal("no operations recorded")
	}
	for i, step := range steps {
		if step.Gas != 0 {
			t.Fatalf("step %d gas %d, want 0 without a meter", i, step.Gas)
		}
	}
}

// Deep nesting, a large slice and a pointer cycle stay inside the limits, and
// every truncation is a note on the value, never silently missing data.
func TestCompositeLimitsAreBoundedAndReported(t *testing.T) {
	_, out := runOpts(t, Options{
		PkgDir:  filepath.Join("..", "testdata", "limits"),
		PkgPath: "gno.land/r/demo/limits",
		TxID:    "txlimits",
		Locals:  true,
	})

	state := readStateDump(t, filepath.Join(out,
		trace.StateFileName("txlimits", 0, "gno.land~r~demo~limits")))

	many, ok := state["many"]
	if !ok || many.Kind != "slice" {
		t.Fatalf("many = %+v, want a slice", many)
	}
	if len(many.Children) != trace.MaxValueItems {
		t.Fatalf("many has %d children, want the %d item limit",
			len(many.Children), trace.MaxValueItems)
	}
	if many.Children[0].Text != "0" || many.Children[trace.MaxValueItems-1].Text != "39" {
		t.Fatalf("large slice values wrong at the edges: %q..%q",
			many.Children[0].Text, many.Children[trace.MaxValueItems-1].Text)
	}
	if _, notes := countNodes(many); !hasNote(notes, "item limit reached") {
		t.Fatalf("large slice does not report the item limit: %v", notes)
	}

	deep, ok := state["deep"]
	if !ok {
		t.Fatalf("deep missing from %v", keysOf(state))
	}
	deepNodes, deepNotes := countNodes(deep)
	if deepNodes > trace.MaxValueNodes {
		t.Fatalf("deep rendered %d nodes, above the %d node limit", deepNodes, trace.MaxValueNodes)
	}
	if !hasNote(deepNotes, "depth limit reached") {
		t.Fatalf("nested map does not report the depth limit: %v", deepNotes)
	}

	// The cycle is bounded by the depth limit, so the walk terminates.
	node, ok := state["node"]
	if !ok {
		t.Fatalf("node missing from %v", keysOf(state))
	}
	nodeNodes, nodeNotes := countNodes(node)
	if nodeNodes > trace.MaxValueNodes {
		t.Fatalf("cycle rendered %d nodes, above the %d node limit", nodeNodes, trace.MaxValueNodes)
	}
	if !hasNote(nodeNotes, "depth limit reached") && !hasNote(nodeNotes, "cycle: this value is already shown above") {
		t.Fatalf("cycle is not reported as bounded: %v", nodeNotes)
	}

	// A struct with a panicking String method is read by field, and the
	// renderer survives: no guest method runs during inspection.
	bomb, ok := state["bomb"]
	if !ok || bomb.Kind != "struct" {
		t.Fatalf("bomb = %+v, want a struct read without a method call", bomb)
	}
	n := childWithKey(bomb, "N")
	if n == nil || n.Text != "7" {
		t.Fatalf("bomb.N = %+v, want the field value 7", n)
	}
}

func keysOf(state map[string]trace.Value) []string {
	out := make([]string, 0, len(state))
	for key := range state {
		out = append(out, key)
	}
	return out
}
