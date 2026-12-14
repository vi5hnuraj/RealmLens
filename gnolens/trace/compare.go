package trace

import (
	"encoding/json"
	"fmt"
	"os"
)

// CompareReport is the result of comparing two recorded executions.
type CompareReport struct {
	A        string `json:"a"`
	B        string `json:"b"`
	StepsA   int    `json:"stepsA"`
	StepsB   int    `json:"stepsB"`
	Same     int    `json:"same"`
	Inserted int    `json:"inserted"`
	Removed  int    `json:"removed"`
	Changed  int    `json:"changed"`
	// FirstDivergence is the first position where the sequences differ, or -1.
	FirstDivergence int `json:"firstDivergence"`
	// GasComparable is false when a side has no gas meter reading.
	GasComparable bool `json:"gasComparable"`
	// FirstChange describes the first field that moved at the first changed
	// operation, when there is one.
	FirstChange *OpDelta `json:"firstChange,omitempty"`
	// Rows is the aligned view, capped for the UI. Truncated says a row was cut.
	Rows      []CompareRow `json:"rows"`
	Truncated bool         `json:"truncated"`
	// DigestOnly means both sequences were too long to align, so only a
	// whole-sequence digest was compared. There are no rows in that case.
	DigestOnly bool `json:"digestOnly"`
}

// CompareRow is one line of the side-by-side view.
//
// Kind is "same" when both sides carry an equal operation, "changed" when the
// pair differs in a listed field, "removed" when only A has the operation and
// "inserted" when only B has it.
type CompareRow struct {
	Index  int      `json:"index"`
	Kind   string   `json:"kind"`
	A      *OpStep  `json:"a,omitempty"`
	B      *OpStep  `json:"b,omitempty"`
	Fields []string `json:"fields,omitempty"`
}

const maxRows = 2000

// OpDelta is one aligned pair that is not identical.
type OpDelta struct {
	Index  int      `json:"index"`
	A      OpStep   `json:"a"`
	B      OpStep   `json:"b"`
	Fields []string `json:"fields"`
}

// CompareOps aligns two operation records and reports the differences.
//
// Alignment is a longest-common-subsequence over opcode names. Locations,
// function names, stack depth and gas are then compared on aligned pairs. A
// sequence longer than maxAlignOps each is compared by hash, because an
// O(n*m) table would cost too much; the report then says so.
func CompareOps(a, b []OpStep) CompareReport {
	report := CompareReport{
		A:               "a",
		B:               "b",
		StepsA:          len(a),
		StepsB:          len(b),
		FirstDivergence: -1,
		GasComparable:   metered(a) && metered(b),
	}

	const maxAlignOps = 8000
	if len(a) > maxAlignOps || len(b) > maxAlignOps {
		// Too large for the table: compare by digest of the whole sequence.
		report.DigestOnly = true
		report.Rows = []CompareRow{}
		if digestOf(a) == digestOf(b) {
			report.Same = minInt(len(a), len(b))
		} else {
			report.Changed = 1
			report.FirstDivergence = 0
		}
		return report
	}

	report.Rows = make([]CompareRow, 0, 64)
	pairs := align(a, b)
	ia, ib := 0, 0
	for _, pair := range pairs {
		removed := pair.ai - ia
		inserted := pair.bi - ib
		if report.FirstDivergence < 0 && removed+inserted > 0 {
			report.FirstDivergence = pair.ai
		}
		for k := ia; k < pair.ai; k++ {
			report.addRow(CompareRow{Index: k, Kind: "removed", A: &a[k]})
		}
		for k := ib; k < pair.bi; k++ {
			report.addRow(CompareRow{Index: k, Kind: "inserted", B: &b[k]})
		}
		report.Removed += removed
		report.Inserted += inserted
		ia, ib = pair.ai+1, pair.bi+1
	}
	report.Removed += len(a) - ia
	report.Inserted += len(b) - ib
	if report.FirstDivergence < 0 && (len(a) > ia || len(b) > ib) {
		// A one-sided tail at the end is still a divergence.
		report.FirstDivergence = ia
	}
	for k := ia; k < len(a); k++ {
		report.addRow(CompareRow{Index: k, Kind: "removed", A: &a[k]})
	}
	for k := ib; k < len(b); k++ {
		report.addRow(CompareRow{Index: k, Kind: "inserted", B: &b[k]})
	}

	for _, pair := range pairs {
		if sameOp(a[pair.ai], b[pair.bi], report.GasComparable) {
			report.Same++
			report.addRow(CompareRow{Index: pair.ai, Kind: "same", A: &a[pair.ai], B: &b[pair.bi]})
			continue
		}
		fields := diffFields(a[pair.ai], b[pair.bi], report.GasComparable)
		if len(fields) == 0 {
			report.Same++
			report.addRow(CompareRow{Index: pair.ai, Kind: "same", A: &a[pair.ai], B: &b[pair.bi]})
			continue
		}
		report.Changed++
		report.addRow(CompareRow{Index: pair.ai, Kind: "changed", A: &a[pair.ai], B: &b[pair.bi], Fields: fields})
		if report.FirstChange == nil {
			report.FirstDivergence = pair.ai
			report.FirstChange = &OpDelta{
				Index:  pair.ai,
				A:      a[pair.ai],
				B:      b[pair.bi],
				Fields: fields,
			}
		}
	}
	return report
}

type pair struct{ ai, bi int }

// align returns matched index pairs from a longest-common-subsequence over the
// opcode names. Identical prefixes and suffixes are matched directly to keep
// the table small in the common case.
func align(a, b []OpStep) []pair {
	out := make([]pair, 0, len(a))
	start := 0
	for start < len(a) && start < len(b) && a[start].Op == b[start].Op {
		out = append(out, pair{start, start})
		start++
	}
	endA, endB := len(a), len(b)
	for endA > start && endB > start && a[endA-1].Op == b[endB-1].Op {
		endA--
		endB--
	}

	n, m := endA-start, endB-start
	if n > 0 && m > 0 {
		// dp[i][j] = LCS length of a[start+i:] and b[start+j:].
		dp := make([][]int32, n+1)
		for i := range dp {
			dp[i] = make([]int32, m+1)
		}
		for i := n - 1; i >= 0; i-- {
			for j := m - 1; j >= 0; j-- {
				if a[start+i].Op == b[start+j].Op {
					dp[i][j] = dp[i+1][j+1] + 1
				} else if dp[i+1][j] >= dp[i][j+1] {
					dp[i][j] = dp[i+1][j]
				} else {
					dp[i][j] = dp[i][j+1]
				}
			}
		}
		i, j := 0, 0
		for i < n && j < m {
			if a[start+i].Op == b[start+j].Op {
				out = append(out, pair{start + i, start + j})
				i++
				j++
			} else if dp[i+1][j] >= dp[i][j+1] {
				i++
			} else {
				j++
			}
		}
	}

	tail := 0
	for endA+tail < len(a) && endB+tail < len(b) {
		out = append(out, pair{endA + tail, endB + tail})
		tail++
	}
	return out
}

func (r *CompareReport) addRow(row CompareRow) {
	if len(r.Rows) >= maxRows {
		r.Truncated = true
		return
	}
	r.Rows = append(r.Rows, row)
}

func sameOp(a, b OpStep, compareGas bool) bool {
	if a.Op != b.Op || a.File != b.File || a.Line != b.Line ||
		a.Function != b.Function || a.Stack != b.Stack {
		return false
	}
	return !compareGas || a.Gas == b.Gas
}

// diffFields lists the fields that differ. Gas is only compared when both
// sides were metered.
func diffFields(a, b OpStep, compareGas bool) []string {
	fields := make([]string, 0, 5)
	if a.Op != b.Op {
		fields = append(fields, "op")
	}
	if a.File != b.File || a.Line != b.Line {
		fields = append(fields, "location")
	}
	if a.Function != b.Function {
		fields = append(fields, "function")
	}
	if a.Stack != b.Stack {
		fields = append(fields, "stack")
	}
	if compareGas && a.Gas != b.Gas {
		fields = append(fields, "gas")
	}
	return fields
}

func metered(steps []OpStep) bool {
	for _, step := range steps {
		if step.Gas > 0 {
			return true
		}
	}
	return false
}

func digestOf(steps []OpStep) string {
	h := uint64(1469598103934665603)
	for _, step := range steps {
		for _, part := range []string{step.Op, step.File, fmt.Sprint(step.Line), step.Function, fmt.Sprint(step.Stack)} {
			for i := 0; i < len(part); i++ {
				h ^= uint64(part[i])
				h *= 1099511628211
			}
		}
	}
	return fmt.Sprint(h)
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// LoadOps reads one operation record from disk.
func LoadOps(path string) ([]OpStep, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var steps []OpStep
	if err := json.Unmarshal(body, &steps); err != nil {
		return nil, fmt.Errorf("decode ops %s: %w", path, err)
	}
	return steps, nil
}

// LoadStateDiff reads one state diff from disk.
func LoadStateDiff(path string) (StateDiff, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return StateDiff{}, err
	}
	var diff StateDiff
	if err := json.Unmarshal(body, &diff); err != nil {
		return StateDiff{}, fmt.Errorf("decode diff %s: %w", path, err)
	}
	return diff, nil
}

// CompareState reports the state changes that differ between two runs.
//
// A name that changed in both runs with the same before and after value is not
// reported. A name that changed in one run only, or to a different value, is.
func CompareState(a, b StateDiff) []StateChange {
	out := make([]StateChange, 0)
	left := map[string]StateChange{}
	for _, change := range a.Changes {
		left[change.Name] = change
	}
	seen := map[string]bool{}
	for _, change := range b.Changes {
		seen[change.Name] = true
		prev, ok := left[change.Name]
		if !ok {
			out = append(out, StateChange{Name: change.Name, Before: change.Before, After: change.After, Kind: "only-in-b"})
			continue
		}
		if prev.Before != change.Before || prev.After != change.After {
			out = append(out, StateChange{Name: change.Name, Before: change.Before, After: change.After, Kind: "differs"})
		}
	}
	for _, change := range a.Changes {
		if !seen[change.Name] {
			out = append(out, StateChange{Name: change.Name, Before: change.Before, After: change.After, Kind: "only-in-a"})
		}
	}
	sortSlice(out)
	return out
}

func sortSlice(changes []StateChange) {
	for i := 1; i < len(changes); i++ {
		for j := i; j > 0 && changes[j].Name < changes[j-1].Name; j-- {
			changes[j], changes[j-1] = changes[j-1], changes[j]
		}
	}
}
