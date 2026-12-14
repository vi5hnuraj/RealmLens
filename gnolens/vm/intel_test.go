package vm

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

// runOpts runs one fixture with explicit options and returns the result and the
// output directory.
func runOpts(t *testing.T, opts Options) (*Result, string) {
	t.Helper()
	opts.OutDir = t.TempDir()
	if opts.Stdout == nil {
		opts.Stdout = io.Discard
	}
	if opts.MaxSteps == 0 {
		opts.MaxSteps = 100_000
	}
	res, err := Run(opts)
	if err != nil {
		t.Fatalf("run %s: %v", opts.PkgDir, err)
	}
	return res, opts.OutDir
}

func readRunMeta(t *testing.T, dir, tx, program string) trace.RunMeta {
	t.Helper()
	got, err := trace.LoadRunMeta(filepath.Join(dir, trace.RunFileName(tx, 0, program)))
	if err != nil {
		t.Fatalf("load run meta: %v", err)
	}
	return got
}

// The frame stack gives entries, exits, callers and realm boundaries without
// any realm event.
func TestCallRecordHasEntryExitAndCrossRealm(t *testing.T) {
	res, out := runOpts(t, Options{
		PkgDir:  filepath.Join("..", "testdata", "rlmain"),
		PkgPath: "gno.land/r/demo/rlmain",
		TxID:    "txcall",
		Deps: []Dependency{{
			PkgPath: "gno.land/r/demo/rlbank",
			Dir:     filepath.Join("..", "testdata", "rlbank"),
		}},
	})
	if res.Err != "" {
		t.Fatalf("unexpected panic: %s", res.Err)
	}

	events, err := trace.LoadCalls(filepath.Join(out,
		trace.CallFileName("txcall", 0, "gno.land~r~demo~rlmain")))
	if err != nil {
		t.Fatalf("load calls: %v", err)
	}
	if len(events) < 4 {
		t.Fatalf("too few call events: %d", len(events))
	}

	var enters, exits int
	var cross *trace.CallEvent
	for i := range events {
		ev := &events[i]
		if ev.Seq != i {
			t.Fatalf("event %d has seq %d", i, ev.Seq)
		}
		switch ev.Kind {
		case "enter":
			enters++
			if ev.Function == "" {
				t.Fatalf("enter without a function at %d", i)
			}
			if ev.CrossRealm && cross == nil {
				cross = ev
			}
		case "exit":
			exits++
		default:
			t.Fatalf("unknown kind %q", ev.Kind)
		}
	}
	if enters == 0 || exits == 0 {
		t.Fatalf("want entries and exits, got %d and %d", enters, exits)
	}
	if cross == nil {
		t.Fatal("no cross-realm entry; rlmain calls rlbank directly")
	}
	if cross.CallerFunc == "" || cross.CallerFile == "" || cross.CallerLine == 0 {
		t.Fatalf("cross-realm entry has no caller site: %+v", cross)
	}
	if cross.Realm == "" {
		t.Fatalf("cross-realm entry has no callee realm: %+v", cross)
	}
}

// A metered run installs the chain gas meter, so the total is a measurement.
func TestMeteredRunReportsRealGas(t *testing.T) {
	res, out := runOpts(t, Options{
		PkgDir:   filepath.Join("..", "testdata", "execpanic"),
		PkgPath:  "gno.land/r/demo/execpanic",
		TxID:     "txgas",
		Metered:  true,
		GasLimit: 20_000_000,
	})
	if res.Err == "" {
		t.Fatal("fixture should panic")
	}
	if !res.Metered {
		t.Fatal("result must report a metered run")
	}
	if res.GasUsed <= 0 {
		t.Fatalf("metered run reported gas %d", res.GasUsed)
	}

	meta := readRunMeta(t, out, "txgas", "gno.land~r~demo~execpanic")
	if !meta.Metered || meta.GasUsed <= 0 {
		t.Fatalf("run meta wrong: %+v", meta)
	}
	if meta.GasLimit != 20_000_000 {
		t.Fatalf("gas limit = %d", meta.GasLimit)
	}
	if meta.GasUsed != res.GasUsed {
		t.Fatalf("meta gas %d != result gas %d", meta.GasUsed, res.GasUsed)
	}
}

// Without -meter the VM has no meter, and the metadata says so. A zero is then
// an absent measurement, not a cost.
func TestUnmeteredRunSaysSo(t *testing.T) {
	res, out := runOpts(t, Options{
		PkgDir:  filepath.Join("..", "testdata", "execclean"),
		PkgPath: "gno.land/r/demo/execclean",
		TxID:    "txunmetered",
	})
	if res.Metered {
		t.Fatal("run without -meter must not report a meter")
	}
	meta := readRunMeta(t, out, "txunmetered", "gno.land~r~demo~execclean")
	if meta.Metered {
		t.Fatalf("run meta claims a meter: %+v", meta)
	}
	if meta.GasUsed != 0 {
		t.Fatalf("unmetered gas = %d, want 0", meta.GasUsed)
	}
}

// A limit that is too small stops the run with the VM's own out-of-gas error.
func TestMeteredRunCanRunOutOfGas(t *testing.T) {
	res, out := runOpts(t, Options{
		PkgDir:   filepath.Join("..", "testdata", "bigloop"),
		PkgPath:  "gno.land/r/demo/bigloop",
		TxID:     "txoog",
		Metered:  true,
		GasLimit: 50_000,
	})
	if res.Err == "" {
		t.Fatal("a 50k gas limit must stop this run")
	}
	meta := readRunMeta(t, out, "txoog", "gno.land~r~demo~bigloop")
	if !meta.OutOfGas {
		t.Fatalf("run meta does not report out of gas: %+v", meta)
	}
}

func readStateDump(t *testing.T, path string) map[string]trace.Value {
	t.Helper()
	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]trace.Value
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("decode state dump: %v", err)
	}
	return out
}

func childWithKey(v trace.Value, key string) *trace.Value {
	for i := range v.Children {
		if v.Children[i].Key == key {
			return &v.Children[i]
		}
	}
	return nil
}

// Structs, slices, maps, pointers and nested composites keep their shape.
func TestCompositeLocalsAreStructured(t *testing.T) {
	_, out := runOpts(t, Options{
		PkgDir:  filepath.Join("..", "testdata", "values"),
		PkgPath: "gno.land/r/demo/values",
		TxID:    "txvalues",
		Locals:  true,
	})

	state := readStateDump(t, filepath.Join(out,
		trace.StateFileName("txvalues", 0, "gno.land~r~demo~values")))

	item, ok := state["item"]
	if !ok || item.Kind != "struct" {
		t.Fatalf("item = %+v, want a struct", item)
	}
	name := childWithKey(item, "Name")
	if name == nil || name.Text != "vault" {
		t.Fatalf("item.Name = %+v", name)
	}
	tags := childWithKey(item, "Tags")
	if tags == nil || tags.Kind != "slice" || len(tags.Children) != 2 {
		t.Fatalf("item.Tags = %+v", tags)
	}

	items, ok := state["items"]
	if !ok || items.Kind != "slice" || len(items.Children) != 2 {
		t.Fatalf("items = %+v", items)
	}
	if items.Children[0].Kind != "struct" {
		t.Fatalf("items[0] = %+v, want a struct", items.Children[0])
	}

	byName, ok := state["byName"]
	if !ok || byName.Kind != "map" || len(byName.Children) != 2 {
		t.Fatalf("byName = %+v", byName)
	}
	if childWithKey(byName, "vault") == nil {
		t.Fatalf("map key vault missing: %+v", byName)
	}

	ptr, ok := state["ptr"]
	if !ok || ptr.Kind != "pointer" || len(ptr.Children) != 1 {
		t.Fatalf("ptr = %+v", ptr)
	}
	if ptr.Children[0].Kind != "struct" {
		t.Fatalf("pointer target = %+v", ptr.Children[0])
	}

	nested, ok := state["nested"]
	if !ok || nested.Kind != "slice" || len(nested.Children) != 1 {
		t.Fatalf("nested = %+v", nested)
	}
	if nested.Children[0].Kind != "map" {
		t.Fatalf("nested[0] = %+v, want a map", nested.Children[0])
	}
	if nested.Children[0].Children[0].Kind != "slice" {
		t.Fatalf("nested map value = %+v, want a slice", nested.Children[0].Children[0])
	}
}

// The scalar path still works, and a limit is reported, never hidden.
func TestScalarLocalStillRendered(t *testing.T) {
	_, out := runOpts(t, Options{
		PkgDir:  filepath.Join("..", "testdata", "execpanic"),
		PkgPath: "gno.land/r/demo/execpanic",
		TxID:    "txscalar",
		Locals:  true,
	})
	state := readStateDump(t, filepath.Join(out,
		trace.StateFileName("txscalar", 0, "gno.land~r~demo~execpanic")))
	found := false
	for _, v := range state {
		if v.Kind == "scalar" && v.Text != "" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("no scalar local in %+v", state)
	}
}
