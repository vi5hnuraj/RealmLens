package analysis

import (
	"fmt"

	"github.com/realmlens/gnolens/trace"
)

// CallDelta is one entry of the aligned function-call comparison.
type CallDelta struct {
	Index  int              `json:"index"`
	Kind   string           `json:"kind"` // same, changed, removed, inserted
	A      *trace.CallEvent `json:"a,omitempty"`
	B      *trace.CallEvent `json:"b,omitempty"`
	Fields []string         `json:"fields,omitempty"`
}

// CallCompareReport compares the function entries of two call records.
//
// Only function entries ("enter" events) are compared, because each exit is
// implied by its entry. Alignment is a longest-common-subsequence over the
// function name. Matched pairs then compare realm, depth, caller site, source
// location and the cross-realm flag, so a call that moved to another realm or
// caller shows up as "changed".
type CallCompareReport struct {
	A               string      `json:"a"`
	B               string      `json:"b"`
	CallsA          int         `json:"callsA"`
	CallsB          int         `json:"callsB"`
	Same            int         `json:"same"`
	Inserted        int         `json:"inserted"`
	Removed         int         `json:"removed"`
	Changed         int         `json:"changed"`
	FirstDivergence int         `json:"firstDivergence"`
	Rows            []CallDelta `json:"rows"`
	Truncated       bool        `json:"truncated"`
	Strategy        string      `json:"strategy"`
	Note            string      `json:"note,omitempty"`
}

const (
	maxCallRows        = 2000
	maxComparedCalls   = 20000
	callExactCellLimit = 25_000_000
	callAlignWindow    = 64
)

// CompareCalls aligns the function entries of two call records.
func CompareCalls(a, b []trace.CallEvent) CallCompareReport {
	ae := enterEvents(a)
	be := enterEvents(b)
	report := CallCompareReport{
		A:               "a",
		B:               "b",
		CallsA:          len(ae),
		CallsB:          len(be),
		FirstDivergence: -1,
		Rows:            []CallDelta{},
		Note:            "function entries from the VM frame stack; exits are implied by entries",
	}
	if len(ae) > maxComparedCalls || len(be) > maxComparedCalls {
		report.Strategy = "too-large"
		report.Note = "call record too large to align; counts only"
		report.Inserted = len(be)
		report.Removed = len(ae)
		report.FirstDivergence = 0
		return report
	}

	ka := make([]string, len(ae))
	kb := make([]string, len(be))
	for i, ev := range ae {
		ka[i] = ev.Function
	}
	for i, ev := range be {
		kb[i] = ev.Function
	}

	var pairs []indexPair
	if int64(len(ae))*int64(len(be)) <= callExactCellLimit {
		report.Strategy = "exact"
		pairs = lcsKeys(ka, kb)
	} else {
		report.Strategy = "windowed"
		pairs = windowKeys(ka, kb)
	}

	ia, ib := 0, 0
	for _, p := range pairs {
		if report.FirstDivergence < 0 && (p.ai > ia || p.bi > ib) {
			report.FirstDivergence = p.ai
		}
		for k := ia; k < p.ai; k++ {
			report.addCallRow(CallDelta{Index: k, Kind: "removed", A: &ae[k]})
			report.Removed++
		}
		for k := ib; k < p.bi; k++ {
			report.addCallRow(CallDelta{Index: k, Kind: "inserted", B: &be[k]})
			report.Inserted++
		}
		ia, ib = p.ai+1, p.bi+1

		fields := diffCall(ae[p.ai], be[p.bi])
		if len(fields) == 0 {
			report.Same++
			report.addCallRow(CallDelta{Index: p.ai, Kind: "same", A: &ae[p.ai], B: &be[p.bi]})
			continue
		}
		report.Changed++
		if report.FirstDivergence < 0 {
			report.FirstDivergence = p.ai
		}
		report.addCallRow(CallDelta{Index: p.ai, Kind: "changed", A: &ae[p.ai], B: &be[p.bi], Fields: fields})
	}
	for k := ia; k < len(ae); k++ {
		if report.FirstDivergence < 0 {
			report.FirstDivergence = k
		}
		report.addCallRow(CallDelta{Index: k, Kind: "removed", A: &ae[k]})
		report.Removed++
	}
	for k := ib; k < len(be); k++ {
		if report.FirstDivergence < 0 {
			report.FirstDivergence = ia
		}
		report.addCallRow(CallDelta{Index: k, Kind: "inserted", B: &be[k]})
		report.Inserted++
	}
	return report
}

func enterEvents(events []trace.CallEvent) []trace.CallEvent {
	out := make([]trace.CallEvent, 0, len(events))
	for _, ev := range events {
		if ev.Kind == "enter" {
			out = append(out, ev)
		}
	}
	return out
}

func (r *CallCompareReport) addCallRow(row CallDelta) {
	if len(r.Rows) >= maxCallRows {
		r.Truncated = true
		return
	}
	r.Rows = append(r.Rows, row)
}

// diffCall lists the fields of a matched pair that differ.
func diffCall(a, b trace.CallEvent) []string {
	fields := make([]string, 0, 6)
	if a.Realm != b.Realm {
		fields = append(fields, "realm")
	}
	if a.Depth != b.Depth {
		fields = append(fields, "depth")
	}
	if a.CallerFunc != b.CallerFunc || a.CallerFile != b.CallerFile || a.CallerLine != b.CallerLine {
		fields = append(fields, "caller")
	}
	if a.File != b.File || a.Line != b.Line {
		fields = append(fields, "location")
	}
	if a.CrossRealm != b.CrossRealm {
		fields = append(fields, "crossRealm")
	}
	if a.Native != b.Native {
		fields = append(fields, "native")
	}
	return fields
}

type indexPair struct{ ai, bi int }

// lcsKeys returns matched index pairs over two key sequences using an exact
// longest-common-subsequence with linear memory.
func lcsKeys(a, b []string) []indexPair {
	out := make([]indexPair, 0, min(len(a), len(b)))
	start := 0
	for start < len(a) && start < len(b) && a[start] == b[start] {
		out = append(out, indexPair{start, start})
		start++
	}
	endA, endB := len(a), len(b)
	for endA > start && endB > start && a[endA-1] == b[endB-1] {
		endA--
		endB--
	}
	out = append(out, hirschbergKeys(a[start:endA], b[start:endB], start, start)...)
	for k := 0; endA+k < len(a) && endB+k < len(b); k++ {
		out = append(out, indexPair{endA + k, endB + k})
	}
	return out
}

func hirschbergKeys(a, b []string, oa, ob int) []indexPair {
	if len(a) == 0 || len(b) == 0 {
		return nil
	}
	if len(a) == 1 {
		for j := range b {
			if b[j] == a[0] {
				return []indexPair{{oa, ob + j}}
			}
		}
		return nil
	}
	mid := len(a) / 2
	forward := lcsKeyRow(a[:mid], b)
	backward := lcsKeyRowReverse(a[mid:], b)
	bestJ, best := 0, int32(-1)
	for j := 0; j <= len(b); j++ {
		if total := forward[j] + backward[j]; total > best {
			best, bestJ = total, j
		}
	}
	out := hirschbergKeys(a[:mid], b[:bestJ], oa, ob)
	return append(out, hirschbergKeys(a[mid:], b[bestJ:], oa+mid, ob+bestJ)...)
}

func lcsKeyRow(a, b []string) []int32 {
	prev := make([]int32, len(b)+1)
	cur := make([]int32, len(b)+1)
	for i := range a {
		cur[0] = 0
		for j := range b {
			switch {
			case a[i] == b[j]:
				cur[j+1] = prev[j] + 1
			case prev[j+1] >= cur[j]:
				cur[j+1] = prev[j+1]
			default:
				cur[j+1] = cur[j]
			}
		}
		prev, cur = cur, prev
	}
	return prev
}

func lcsKeyRowReverse(a, b []string) []int32 {
	next := make([]int32, len(b)+1)
	cur := make([]int32, len(b)+1)
	for i := len(a) - 1; i >= 0; i-- {
		cur[len(b)] = 0
		for j := len(b) - 1; j >= 0; j-- {
			switch {
			case a[i] == b[j]:
				cur[j] = next[j+1] + 1
			case next[j] >= cur[j+1]:
				cur[j] = next[j]
			default:
				cur[j] = cur[j+1]
			}
		}
		next, cur = cur, next
	}
	return next
}

// windowKeys is the bounded realignment used when the streams are too large
// for an exact table. It is the same strategy the operation comparison uses.
func windowKeys(a, b []string) []indexPair {
	out := make([]indexPair, 0, min(len(a), len(b)))
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		if a[i] == b[j] {
			out = append(out, indexPair{i, j})
			i++
			j++
			continue
		}
		skipA, skipB := -1, -1
		for k := 1; k <= callAlignWindow && i+k < len(a); k++ {
			if a[i+k] == b[j] {
				skipA = k
				break
			}
		}
		for k := 1; k <= callAlignWindow && j+k < len(b); k++ {
			if a[i] == b[j+k] {
				skipB = k
				break
			}
		}
		switch {
		case skipA > 0 && (skipB < 0 || skipA <= skipB):
			i += skipA
		case skipB > 0:
			j += skipB
		default:
			out = append(out, indexPair{i, j})
			i++
			j++
		}
	}
	return out
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// CallKey is a short stable label for a call event, used in messages.
func CallKey(ev trace.CallEvent) string {
	realm := ev.Realm
	if realm == "" {
		realm = unknownRealm
	}
	return fmt.Sprintf("%s.%s", realm, ev.Function)
}
