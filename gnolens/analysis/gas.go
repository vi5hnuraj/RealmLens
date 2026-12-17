// Package analysis derives reports from recorded RealmLens traces.
//
// Every function here reads existing trace data (operations, call events,
// state diffs and call-boundary snapshots). Nothing is re-executed and no
// value is invented. A report says where its numbers come from, and a missing
// measurement (for example an unmetered gas run) is reported as missing.
package analysis

import (
	"sort"
	"strings"

	"github.com/realmlens/gnolens/trace"
)

// GasOptions controls a gas analysis.
type GasOptions struct {
	// TotalGas is the meter total at the end of the run (RunMeta.GasUsed).
	TotalGas int64
	// Metered must be true only when a real VM gas meter ran.
	Metered bool
	// TopN is how many expensive operations to list. 0 means 10.
	TopN int
	// RealmByFunction maps "function|file" or "function" to a package path.
	// It is a fallback for old operation records that have no realm field.
	RealmByFunction map[string]string
}

// GasShare is the gas attributed to one function or one realm.
type GasShare struct {
	Realm    string  `json:"realm,omitempty"`
	Function string  `json:"function,omitempty"`
	File     string  `json:"file,omitempty"`
	Gas      int64   `json:"gas"`
	Ops      int     `json:"ops"`
	Share    float64 `json:"share"`
}

// HotOp is one operation with the gas it was charged.
type HotOp struct {
	Index    int    `json:"index"`
	Op       string `json:"op"`
	Function string `json:"function,omitempty"`
	Realm    string `json:"realm,omitempty"`
	File     string `json:"file,omitempty"`
	Line     uint64 `json:"line"`
	Gas      int64  `json:"gas"`
}

// GasReport is the gas breakdown of one recorded run.
type GasReport struct {
	Metered       bool       `json:"metered"`
	Source        string     `json:"source"`
	TotalGas      int64      `json:"totalGas"`
	AttributedGas int64      `json:"attributedGas"`
	OpCount       int        `json:"opCount"`
	ByRealm       []GasShare `json:"byRealm"`
	ByFunction    []GasShare `json:"byFunction"`
	HotOps        []HotOp    `json:"hotOps"`
	Note          string     `json:"note,omitempty"`
}

const (
	unknownRealm = "(unknown realm)"
	topLevelName = "(top level)"
	gasNote      = "Gas is the metered reading delta between consecutive operations. " +
		"The cost of step i is reading[i+1]-reading[i]; the first reading is " +
		"charged to step 0 and the rest of the meter total to the last step."
	unmeteredNote = "No gas meter ran on this trace. Readings are zero and no " +
		"cost is claimed. Re-run with gnolens -ops -meter."
	// maxHotOps caps the expensive operation list even if TopN is large.
	maxHotOps = 1000
)

// AnalyzeGas builds function, realm and per-operation gas shares from one
// operation record. An unmetered run returns an empty report with a note.
func AnalyzeGas(steps []trace.OpStep, opts GasOptions) GasReport {
	report := GasReport{
		Metered:    opts.Metered,
		OpCount:    len(steps),
		ByRealm:    []GasShare{},
		ByFunction: []GasShare{},
		HotOps:     []HotOp{},
	}
	if len(steps) == 0 {
		report.Metered = false
		report.Source = "no operations recorded"
		report.Note = "No operation record was captured, so no gas breakdown is possible."
		return report
	}
	if !opts.Metered {
		report.Source = "unmetered: no VM gas meter on this run"
		report.Note = unmeteredNote
		return report
	}

	total := opts.TotalGas
	for _, step := range steps {
		if step.Gas > total {
			total = step.Gas
		}
	}
	report.TotalGas = total
	report.Source = "measured by the GnoVM gas meter (gnolens -meter)"
	report.Note = gasNote

	costs := gasCosts(steps, total)

	var attributed int64
	byFunc := map[string]*GasShare{}
	byRealm := map[string]*GasShare{}
	hot := make([]HotOp, 0, 32)

	for i, step := range steps {
		cost := costs[i]
		if cost <= 0 {
			continue
		}
		attributed += cost
		realm, fn := realmAndFunction(step, opts.RealmByFunction, i)

		fk := realm + "\x00" + fn + "\x00" + step.File
		fs := byFunc[fk]
		if fs == nil {
			fs = &GasShare{Realm: realm, Function: fn, File: step.File}
			byFunc[fk] = fs
		}
		fs.Gas += cost
		fs.Ops++

		rs := byRealm[realm]
		if rs == nil {
			rs = &GasShare{Realm: realm}
			byRealm[realm] = rs
		}
		rs.Gas += cost
		rs.Ops++

		hot = append(hot, HotOp{
			Index:    i,
			Op:       step.Op,
			Function: fn,
			Realm:    realm,
			File:     step.File,
			Line:     step.Line,
			Gas:      cost,
		})
	}
	report.AttributedGas = attributed

	for _, s := range byFunc {
		s.Share = share(s.Gas, total)
		report.ByFunction = append(report.ByFunction, *s)
	}
	for _, s := range byRealm {
		s.Share = share(s.Gas, total)
		report.ByRealm = append(report.ByRealm, *s)
	}
	sort.Slice(report.ByFunction, func(i, j int) bool {
		a, b := report.ByFunction[i], report.ByFunction[j]
		if a.Gas != b.Gas {
			return a.Gas > b.Gas
		}
		if a.Realm != b.Realm {
			return a.Realm < b.Realm
		}
		if a.Function != b.Function {
			return a.Function < b.Function
		}
		return a.File < b.File
	})
	sort.Slice(report.ByRealm, func(i, j int) bool {
		a, b := report.ByRealm[i], report.ByRealm[j]
		if a.Gas != b.Gas {
			return a.Gas > b.Gas
		}
		return a.Realm < b.Realm
	})

	topN := opts.TopN
	if topN <= 0 {
		topN = 10
	}
	if topN > maxHotOps {
		topN = maxHotOps
	}
	sort.SliceStable(hot, func(i, j int) bool {
		if hot[i].Gas != hot[j].Gas {
			return hot[i].Gas > hot[j].Gas
		}
		return hot[i].Index < hot[j].Index
	})
	if len(hot) > topN {
		hot = hot[:topN]
	}
	report.HotOps = hot
	return report
}

// gasCosts assigns each meter delta to the step that consumed it. The reading
// at step i is taken before step i runs, so the growth between reading[i-1]
// and reading[i] is the cost of step i-1. The reading before step 0 is charged
// to step 0, and the rest of the meter total to the last step. The sum of the
// result always equals total. A real meter never counts backwards; if a
// recording does, the reading is held flat (clamped), never counted as a
// negative cost.
func gasCosts(steps []trace.OpStep, total int64) []int64 {
	n := len(steps)
	costs := make([]int64, n)
	if n == 0 {
		return costs
	}
	readings := make([]int64, n)
	var peak int64
	for i, step := range steps {
		if step.Gas > peak {
			peak = step.Gas
		}
		readings[i] = peak
	}
	if readings[0] > 0 {
		costs[0] += readings[0]
	}
	for i := 1; i < n; i++ {
		if d := readings[i] - readings[i-1]; d > 0 {
			costs[i-1] += d
		}
	}
	if rest := total - readings[n-1]; rest > 0 {
		costs[n-1] += rest
	}
	return costs
}

// realmAndFunction fills the realm for an old operation record that carries
// none, from the caller's lookup table. An unknown realm is labelled, not
// guessed.
func realmAndFunction(step trace.OpStep, lookup map[string]string, _ int) (string, string) {
	realm := step.Realm
	if realm == "" && len(lookup) > 0 {
		if r, ok := lookup[step.Function+"|"+step.File]; ok && r != "" {
			realm = r
		} else if r, ok := lookup[step.Function]; ok && r != "" {
			realm = r
		}
	}
	if realm == "" {
		realm = unknownRealm
	}
	fn := strings.TrimSpace(step.Function)
	if fn == "" {
		fn = topLevelName
	}
	return realm, fn
}

func share(gas, total int64) float64 {
	if total <= 0 {
		return 0
	}
	return float64(gas) * 100 / float64(total)
}
