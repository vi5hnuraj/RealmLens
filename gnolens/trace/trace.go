// Package trace builds the execution tree and writes it as JSON.
//
// The wire format is a list of nodes:
//
//	[{ "instruction": 0,
//	   "step": { "file": "...", "line": 12, "call": true, "function": "..." },
//	   "children": [] }]
//
// The schema stays stable so any trace reader can load a RealmLens trace.
//
// All tree building is implemented in this package with the Go standard
// library. A step holds a source location and, for a call, a function name.
package trace

import (
	"encoding/json"
	"fmt"
	"os"
)

// TraceStep is one recorded step: a source location and an optional function.
//
// A plain line step has no function; a call or a log sets it. A pointer keeps
// `null` on the wire.
type TraceStep struct {
	File     string  `json:"file"`
	Line     uint64  `json:"line"`
	Call     bool    `json:"call"`
	Function *string `json:"function"`
	// Realm records the package path of the frame, so a cross-package or
	// cross-realm call can be marked. Readers that do not know the key ignore it.
	Realm string `json:"realm,omitempty"`
}

// InstructionTrace holds the steps of one message.
type InstructionTrace struct {
	Instruction uint64      `json:"instruction"`
	Trace       []TraceStep `json:"trace"`
}

// TraceNode is one node of the call tree.
type TraceNode struct {
	Instruction uint64      `json:"instruction"`
	Step        TraceStep   `json:"step"`
	Children    []TraceNode `json:"children"`
}

// StepLog pairs a message index with one captured log line. The Gno VM has no
// program counter, so LineLog is the location-based form.
type StepLog struct {
	Instruction uint64
	Message     string
}

// LineLog attaches a log line to a source location. The Gno VM reports a file
// and a line, not a program counter, so the reader picks the nearest node by
// file and line.
type LineLog struct {
	File    string
	Line    uint64
	Message string
}

// Fn returns a pointer to a string, for the `function` field.
func Fn(name string) *string { return &name }

// Step builds a TraceStep with a function name.
func Step(file string, line uint64, call bool, function string) TraceStep {
	return TraceStep{File: file, Line: line, Call: call, Function: Fn(function)}
}

// LineStep builds a source-line TraceStep with a null function. This is the
// form used for an innermost source location.
func LineStep(file string, line uint64) TraceStep {
	return TraceStep{File: file, Line: line, Call: false}
}

// equalStep reports whether two steps hold the same location and call.
func equalStep(a, b TraceStep) bool {
	if a.File != b.File || a.Line != b.Line || a.Call != b.Call || a.Realm != b.Realm {
		return false
	}
	if a.Function == nil || b.Function == nil {
		return a.Function == nil && b.Function == nil
	}
	return *a.Function == *b.Function
}

// findOrCreateChild returns the child with the same step, or appends a new one.
func findOrCreateChild(children *[]TraceNode, step TraceStep, instruction uint64) *TraceNode {
	for i := range *children {
		if equalStep((*children)[i].Step, step) {
			return &(*children)[i]
		}
	}
	*children = append(*children, TraceNode{
		Instruction: instruction,
		Step:        step,
		Children:    []TraceNode{},
	})
	return &(*children)[len(*children)-1]
}

// BuildTraceTree builds the node tree from the recorded steps.
func BuildTraceTree(sequential []InstructionTrace) []TraceNode {
	roots := []TraceNode{}
	for _, instr := range sequential {
		current := &roots
		for _, step := range instr.Trace {
			node := findOrCreateChild(current, step, instr.Instruction)
			current = &node.Children
		}
	}
	return roots
}

// PushToLastLeaf appends a node to the deepest last child.
func PushToLastLeaf(roots []TraceNode, newTrace TraceNode) []TraceNode {
	if len(roots) == 0 {
		return append(roots, newTrace)
	}
	deepest := &roots[len(roots)-1]
	for len(deepest.Children) > 0 {
		deepest = &deepest.Children[len(deepest.Children)-1]
	}
	if deepest.Step.Line > 0 {
		deepest.Children = append(deepest.Children, newTrace)
	} else {
		roots = append(roots, newTrace)
	}
	return roots
}

// BestPath is one match: the path to the node, its distance and its depth.
type BestPath struct {
	Path  []int
	Diff  int64
	Depth int
}

// FindBestPath picks the node that best matches a log location.
//
// An exact instruction match wins, then a match eight instructions ahead (a
// fixed stride), then the closest instruction not greater than the target. On
// a tie the deepest frame wins.
func FindBestPath(nodes []TraceNode, instr uint64, depth int, prefix []int) *BestPath {
	var best *BestPath

	for i, node := range nodes {
		instrOfNode := node.Instruction

		if instrOfNode == instr {
			p := appendPath(prefix, i)
			return &BestPath{Path: p, Diff: 0, Depth: depth}
		}
		if instrOfNode == instr+8 {
			p := appendPath(prefix, i)
			return &BestPath{Path: p, Diff: 1, Depth: depth}
		}
		if instrOfNode <= instr {
			diff := int64(instr) - int64(instrOfNode)
			if diff < 0 {
				diff = -diff
			}
			replace := best == nil
			if best != nil && (diff < best.Diff || (diff == best.Diff && depth > best.Depth)) {
				replace = true
			}
			if replace {
				best = &BestPath{Path: appendPath(prefix, i), Diff: diff, Depth: depth}
			}
		}

		childPrefix := appendPath(prefix, i)
		if child := FindBestPath(node.Children, instr, depth+1, childPrefix); child != nil {
			if best == nil || child.Diff < best.Diff ||
				(child.Diff == best.Diff && child.Depth > best.Depth) {
				best = child
			}
		}
	}

	return best
}

func appendPath(prefix []int, i int) []int {
	out := make([]int, len(prefix)+1)
	copy(out, prefix)
	out[len(prefix)] = i
	return out
}

// InterpolateLogs attaches each log to the step that produced it.
// Logs are inserted one at a time in order, and each insert can move the path
// for the next one.
func InterpolateLogs(nodes []TraceNode, logs []StepLog) []TraceNode {
	for _, entry := range logs {
		best := FindBestPath(nodes, entry.Instruction, 0, nil)
		if best == nil {
			continue
		}
		nodes = insertLogAtPath(nodes, best.Path, entry.Instruction, entry.Message)
	}
	return nodes
}

// insertLogAtPath writes one log node at a path from FindBestPath.
func insertLogAtPath(nodes []TraceNode, path []int, instruction uint64, message string) []TraceNode {
	current := &nodes
	for depth, idx := range path {
		if idx >= len(*current) {
			return nodes
		}
		if depth == len(path)-1 {
			target := &(*current)[idx]
			logNode := TraceNode{
				Instruction: instruction,
				Step: TraceStep{
					File:     "",
					Line:     0,
					Call:     false,
					Function: Fn(message),
				},
				Children: []TraceNode{},
			}
			if target.Step.Line == 0 {
				// The log goes on the same level when the target has no line.
				*current = append(*current, logNode)
				return nodes
			}
			target.Children = append(target.Children, logNode)
			return nodes
		}
		current = &(*current)[idx].Children
	}
	return nodes
}

// nearestNode finds the closest node for a log that carries a source line:
// exact file+line wins, then the closest line in the same file, preferring
// the deeper node on ties.
func nearestNode(nodes []TraceNode, file string, line uint64, depth int, prefix []int) *BestPath {
	var best *BestPath
	for i, node := range nodes {
		if node.Step.File == file {
			var diff int64
			switch {
			case node.Step.Line == line:
				return &BestPath{Path: appendPath(prefix, i), Diff: 0, Depth: depth}
			case node.Step.Line <= line:
				diff = int64(line - node.Step.Line)
			default:
				diff = int64(node.Step.Line - line)
			}
			replace := best == nil || diff < best.Diff ||
				(diff == best.Diff && depth > best.Depth)
			if replace {
				best = &BestPath{Path: appendPath(prefix, i), Diff: diff, Depth: depth}
			}
		}
		child := nearestNode(node.Children, file, line, depth+1, appendPath(prefix, i))
		if child != nil && (best == nil || child.Diff < best.Diff ||
			(child.Diff == best.Diff && child.Depth > best.Depth)) {
			best = child
		}
	}
	return best
}

// InterpolateLogsAtLine attaches each log to the step that produced it, else
// to the nearest preceding step at the greatest depth. It matches on the
// source location the VM reports.
//
// `instruction` is the message index, which every node of that section
// carries. The log node must not fall back to 0 when the run is tracing
// message 1 or later.
func InterpolateLogsAtLine(nodes []TraceNode, logs []LineLog, instruction uint64) []TraceNode {
	for _, entry := range logs {
		best := nearestNode(nodes, entry.File, entry.Line, 0, nil)
		if best == nil {
			continue
		}
		nodes = insertLogAtPath(nodes, best.Path, instruction, entry.Message)
	}
	return nodes
}

// OpStep is one VM operation with the source location it ran at.
//
// The Gno VM calls the debugger before every operation, so this is the real
// execution order. The VM is a stack machine: Stack is the value stack depth.
// Gas is the meter reading at the step, in gas units. Op is the VM opcode name.
type OpStep struct {
	Instruction uint64 `json:"instruction"`
	Op          string `json:"op"`
	File        string `json:"file"`
	Line        uint64 `json:"line"`
	Function    string `json:"function,omitempty"`
	// Realm is the package path of the innermost frame. Old traces do not
	// carry it; readers must treat an empty value as unknown.
	Realm string `json:"realm,omitempty"`
	Stack int    `json:"stack"`
	Gas   int64  `json:"gas"`
}

// FileName ports the trace file name from `_wrap_steps`:
//
//	{tx}_{instruction}_{program}_{depth}.json
func FileName(tx string, instruction uint8, program string, depth int) string {
	return fmt.Sprintf("%s_%d_%s_%d.json", tx, instruction, program, depth)
}

// OpsFileName names the file that holds the operation steps:
//
//	{tx}_{instruction}_{program}_ops.json
func OpsFileName(tx string, instruction uint8, program string) string {
	return fmt.Sprintf("%s_%d_%s_ops.json", tx, instruction, program)
}

// SaveOps writes the operation steps as indented JSON to one file.
func SaveOps(steps []OpStep, path string) error {
	if steps == nil {
		steps = []OpStep{}
	}
	body, err := json.MarshalIndent(steps, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal ops: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}

// StateChange is one package-level value that moved during a run.
type StateChange struct {
	Name   string `json:"name"`
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty"`
	// Kind is "changed", "added" or "removed".
	Kind string `json:"kind"`
}

// StateDiff is the before-and-after view of one package run.
type StateDiff struct {
	Realm   string            `json:"realm"`
	Before  map[string]string `json:"before"`
	After   map[string]string `json:"after"`
	Changes []StateChange     `json:"changes"`
}

// DiffFileName names the state diff file:
//
//	{tx}_{instruction}_{program}_diff.json
func DiffFileName(tx string, instruction uint8, program string) string {
	return fmt.Sprintf("%s_%d_%s_diff.json", tx, instruction, program)
}

// SaveStateDiff writes the state diff as indented JSON to one file.
func SaveStateDiff(diff StateDiff, path string) error {
	body, err := json.MarshalIndent(diff, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal state diff: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}

// StateFileName ports the error state file name:
//
//	{tx}_{instruction}_{program}_error.json
func StateFileName(tx string, instruction uint8, program string) string {
	return fmt.Sprintf("%s_%d_%s_error.json", tx, instruction, program)
}

// ErrorNode ports the error node built at the end of `_wrap_steps`:
// file "", line 0, call true, function = error text.
func ErrorNode(instruction uint64, errText string) TraceNode {
	return TraceNode{
		Instruction: instruction,
		Step: TraceStep{
			File:     "",
			Line:     0,
			Call:     true,
			Function: Fn(errText),
		},
		Children: []TraceNode{},
	}
}

// SaveTrace writes the nodes as indented JSON to one file.
func SaveTrace(nodes []TraceNode, path string) error {
	if nodes == nil {
		nodes = []TraceNode{}
	}
	body, err := json.MarshalIndent(nodes, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal trace: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}

// SaveState writes the captured frame values as indented JSON to one file.
// Each value is a tree, so a composite local keeps its shape.
func SaveState(state map[string]Value, path string) error {
	if state == nil {
		state = map[string]Value{}
	}
	body, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal state: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}
