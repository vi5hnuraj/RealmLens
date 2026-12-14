package trace

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestBuildTraceTreeShape(t *testing.T) {
	steps := []InstructionTrace{
		{
			Instruction: 0,
			Trace: []TraceStep{
				Step("main.gno", 10, false, "main"),
				Step("main.gno", 11, true, "deposit"),
				Step("main.gno", 4, false, "deposit"),
				LineStep("main.gno", 5),
			},
		},
		{
			Instruction: 0,
			Trace: []TraceStep{
				Step("main.gno", 10, false, "main"),
				Step("main.gno", 11, true, "deposit"),
				Step("main.gno", 4, false, "deposit"),
				LineStep("main.gno", 6),
			},
		},
	}

	roots := BuildTraceTree(steps)
	if len(roots) != 1 {
		t.Fatalf("want 1 root, got %d", len(roots))
	}
	root := roots[0]
	if root.Step.File != "main.gno" || root.Step.Line != 10 || *root.Step.Function != "main" {
		t.Fatalf("unexpected root: %+v", root.Step)
	}
	if len(root.Children) != 1 {
		t.Fatalf("want 1 child, got %d", len(root.Children))
	}
	call := root.Children[0]
	if !call.Step.Call || call.Step.Line != 11 || *call.Step.Function != "deposit" {
		t.Fatalf("unexpected call node: %+v", call.Step)
	}
	if len(call.Children) != 1 || len(call.Children[0].Children) != 2 {
		t.Fatalf("want decl with two source lines, got %+v", call.Children)
	}
}

func TestBuildTraceTreeDeduplicates(t *testing.T) {
	step := LineStep("a.gno", 7)
	roots := BuildTraceTree([]InstructionTrace{
		{Instruction: 0, Trace: []TraceStep{step}},
		{Instruction: 0, Trace: []TraceStep{step}},
	})
	if len(roots) != 1 || len(roots[0].Children) != 0 {
		t.Fatalf("duplicate step must not create a second node: %+v", roots)
	}
}

func TestPushToLastLeaf(t *testing.T) {
	roots := []TraceNode{}
	roots = PushToLastLeaf(roots, ErrorNode(0, "boom"))
	if len(roots) != 1 || *roots[0].Step.Function != "boom" {
		t.Fatalf("empty tree must take the node as root: %+v", roots)
	}

	tree := BuildTraceTree([]InstructionTrace{{
		Instruction: 0,
		Trace:       []TraceStep{LineStep("a.gno", 3)},
	}})
	tree = PushToLastLeaf(tree, ErrorNode(0, "boom"))
	if len(tree[0].Children) != 1 {
		t.Fatalf("error must attach under the last line node: %+v", tree)
	}
}

func TestInterpolateLogsExactAndNearest(t *testing.T) {
	steps := []InstructionTrace{
		{Instruction: 0, Trace: []TraceStep{Step("a.gno", 1, false, "main"), LineStep("a.gno", 2)}},
		{Instruction: 0, Trace: []TraceStep{Step("a.gno", 1, false, "main"), LineStep("a.gno", 9)}},
	}
	roots := BuildTraceTree(steps)
	roots = InterpolateLogs(roots, []StepLog{
		{Instruction: 0, Message: "near-first"},
		{Instruction: 0, Message: "near-second"},
	})

	var logs []string
	var walk func(nodes []TraceNode)
	walk = func(nodes []TraceNode) {
		for _, n := range nodes {
			if n.Step.Line == 0 && n.Step.Function != nil {
				logs = append(logs, *n.Step.Function)
			}
			walk(n.Children)
		}
	}
	walk(roots)
	if len(logs) != 2 {
		t.Fatalf("want 2 log nodes, got %v", logs)
	}
}

func TestInterpolateLogsAtLinePrefersExactFileAndLine(t *testing.T) {
	roots := BuildTraceTree([]InstructionTrace{{
		Instruction: 0,
		Trace: []TraceStep{
			Step("a.gno", 1, false, "main"),
			LineStep("a.gno", 4),
			LineStep("a.gno", 8),
		},
	}})
	roots = InterpolateLogsAtLine(roots, []LineLog{{File: "a.gno", Line: 8, Message: "hello"}}, 3)

	found := false
	var walk func(nodes []TraceNode)
	walk = func(nodes []TraceNode) {
		for _, n := range nodes {
			if n.Step.Line == 8 && len(n.Children) == 1 &&
				n.Children[0].Step.Function != nil && *n.Children[0].Step.Function == "hello" {
				if n.Children[0].Instruction != 3 {
					t.Fatalf("log node must carry the message index, got %d", n.Children[0].Instruction)
				}
				found = true
			}
			walk(n.Children)
		}
	}
	walk(roots)
	if !found {
		t.Fatalf("log must attach to the exact line: %+v", roots)
	}
}

func TestFileNameFormatIsStable(t *testing.T) {
	got := FileName("abc", 2, "gno.land.r.demo.x", 3)
	want := "abc_2_gno.land.r.demo.x_3.json"
	if got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
	if StateFileName("abc", 2, "p") != "abc_2_p_error.json" {
		t.Fatal("state file name changed")
	}
}

func TestSaveTraceProducesTraceJSON(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t.json")
	roots := BuildTraceTree([]InstructionTrace{{
		Instruction: 0,
		Trace: []TraceStep{
			Step("main.gno", 1, false, "main"),
			LineStep("main.gno", 2),
		},
	}})
	if err := SaveTrace(roots, path); err != nil {
		t.Fatal(err)
	}

	body, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var decoded []map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("not valid JSON: %v", err)
	}
	step := decoded[0]["step"].(map[string]any)
	if step["file"] != "main.gno" || step["call"] != false || step["function"] != "main" {
		t.Fatalf("unexpected step JSON: %+v", step)
	}
	if _, ok := step["line"].(float64); !ok {
		t.Fatalf("line must be a JSON number: %+v", step["line"])
	}
}

func TestIntervalTreeSearchDeepest(t *testing.T) {
	tree := BuildIntervalTree([]Interval{
		{Begin: 1, End: 20, Name: "outer", File: "a.gno", Depth: 0},
		{Begin: 5, End: 9, Name: "inner", File: "a.gno", Depth: 1},
		{Begin: 12, End: 15, Name: "other", File: "a.gno", Depth: 1},
	})
	if got := tree.SearchDeepest(6); got == nil || got.Name != "inner" {
		t.Fatalf("want inner, got %+v", got)
	}
	if got := tree.SearchDeepest(10); got == nil || got.Name != "outer" {
		t.Fatalf("want outer, got %+v", got)
	}
	if got := tree.SearchDeepest(99); got != nil {
		t.Fatalf("want nil outside every range, got %+v", got)
	}

	idx := NewSourceIndex(map[string][]Interval{
		"a.gno": {{Begin: 1, End: 20, Name: "outer", File: "a.gno"}},
	})
	if name, ok := idx.FunctionAt("a.gno", 7); !ok || name != "outer" {
		t.Fatalf("index lookup failed: %q %v", name, ok)
	}
}
