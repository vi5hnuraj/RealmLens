package analysis

import (
	"path"
	"strings"

	"github.com/realmlens/gnolens/trace"
)

// StateChangeRef points at one recorded package value change.
type StateChangeRef struct {
	Realm  string `json:"realm"`
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty"`
}

// EvidenceRef is one structured pointer into a recorded trace. Every field is
// copied from trace data or from the source file it names. No reference is
// created for something the trace does not contain.
//
// Kind is one of: operation, state-change, call, finding, failure, gas-meta.
// Confidence is set for findings ("confirmed" or "heuristic") and for fix
// suggestions ("recommendation").
type EvidenceRef struct {
	TraceID        string          `json:"traceId"`
	Kind           string          `json:"kind"`
	OperationIndex *int            `json:"operationIndex,omitempty"`
	Seq            *int            `json:"seq,omitempty"`
	Function       string          `json:"function,omitempty"`
	Realm          string          `json:"realm,omitempty"`
	File           string          `json:"file,omitempty"`
	Line           uint64          `json:"line,omitempty"`
	Gas            *int64          `json:"gas,omitempty"`
	GasMeasurement string          `json:"gasMeasurement,omitempty"`
	StateChange    *StateChangeRef `json:"stateChange,omitempty"`
	OtherChange    *StateChangeRef `json:"otherStateChange,omitempty"`
	Confidence     string          `json:"confidence,omitempty"`
	Rule           string          `json:"rule,omitempty"`
	SourceLine     string          `json:"sourceLine,omitempty"`
	Note           string          `json:"note,omitempty"`
}

// GasMeasurement labels for evidence.
const (
	MeasurementMetered   = "measured: GnoVM gas meter (gnolens -meter)"
	MeasurementUnmetered = "unmetered: no VM gas meter on this run"
	MeasurementMeta      = "measured: VM gas meter total (RunMeta.GasUsed)"
)

// IntPtr and Int64Ptr help build optional evidence fields.
func IntPtr(v int) *int       { return &v }
func Int64Ptr(v int64) *int64 { return &v }

// CapEvidence limits an evidence list and reports whether anything was cut.
func CapEvidence(refs []EvidenceRef, max int) (kept []EvidenceRef, total int, truncated bool) {
	total = len(refs)
	if kept == nil {
		kept = []EvidenceRef{}
	}
	if max <= 0 || total <= max {
		return append(kept, refs...), total, false
	}
	return append(kept, refs[:max]...), total, true
}

// GasEvidence returns one reference per hot operation listed in a metered
// report. An unmetered report has no operation gas evidence: a zero reading is
// not a measurement.
func GasEvidence(traceID string, report GasReport) []EvidenceRef {
	out := make([]EvidenceRef, 0, len(report.HotOps))
	if !report.Metered {
		return append(out, EvidenceRef{
			TraceID:        traceID,
			Kind:           "gas-meta",
			GasMeasurement: MeasurementUnmetered,
			Note:           "No gas meter ran on this trace; no operation gas is claimed.",
		})
	}
	for _, op := range report.HotOps {
		out = append(out, EvidenceRef{
			TraceID:        traceID,
			Kind:           "operation",
			OperationIndex: IntPtr(op.Index),
			Function:       op.Function,
			Realm:          op.Realm,
			File:           op.File,
			Line:           op.Line,
			Gas:            Int64Ptr(op.Gas),
			GasMeasurement: MeasurementMetered,
			Note:           "index is the operation position in the merged operation record",
		})
	}
	return out
}

// StateEvidence turns grouped state changes into evidence references. Each
// reference carries the call that owned the change and the realm that owns the
// changed value.
func StateEvidence(traceID string, groups StateGroups) []EvidenceRef {
	out := make([]EvidenceRef, 0, groups.ChangeCount)
	for _, g := range groups.Groups {
		for _, ch := range g.Changes {
			seq := ch.Seq
			out = append(out, EvidenceRef{
				TraceID:  traceID,
				Kind:     "state-change",
				Seq:      &seq,
				Function: g.Function,
				Realm:    g.Realm,
				File:     ch.File,
				Line:     ch.Line,
				StateChange: &StateChangeRef{
					Realm: ch.Realm, Name: ch.Name, Kind: ch.Kind,
					Before: ch.Before, After: ch.After,
				},
				Confidence: "confirmed",
				Note:       "captured at the " + g.Event + " snapshot of call event " + itoa(ch.Seq),
			})
		}
	}
	return out
}

// StateDiffsEvidence lists the recorded state diffs with no call grouping (the
// fallback when a trace has no call-boundary snapshots).
func StateDiffsEvidence(traceID string, diffs map[string]trace.StateDiff) []EvidenceRef {
	out := make([]EvidenceRef, 0)
	realms := make([]string, 0, len(diffs))
	for realm := range diffs {
		realms = append(realms, realm)
	}
	sortStrings(realms)
	for _, realm := range realms {
		diff := diffs[realm]
		for _, ch := range diff.Changes {
			out = append(out, EvidenceRef{
				TraceID: traceID,
				Kind:    "state-change",
				Realm:   realm,
				StateChange: &StateChangeRef{
					Realm: realm, Name: ch.Name, Kind: ch.Kind,
					Before: ch.Before, After: ch.After,
				},
				Confidence: "confirmed",
				Note:       "package-level before/after store snapshot; no call boundary was recorded",
			})
		}
	}
	return out
}

// CallCompareEvidence points each differing call row at the call event on its
// side. The trace id is the side's own trace id.
func CallCompareEvidence(a, b string, report CallCompareReport) []EvidenceRef {
	out := make([]EvidenceRef, 0)
	for _, row := range report.Rows {
		if row.Kind == "same" {
			continue
		}
		note := "call comparison row " + row.Kind
		if len(row.Fields) > 0 {
			note += "; changed fields: " + strings.Join(row.Fields, ", ")
		}
		if row.A != nil {
			seq := row.A.Seq
			out = append(out, EvidenceRef{
				TraceID: a, Kind: "call", Seq: &seq,
				Function: row.A.Function, Realm: row.A.Realm,
				File: row.A.File, Line: row.A.Line,
				Confidence: "confirmed", Note: note + " (side A)",
			})
		}
		if row.B != nil {
			seq := row.B.Seq
			out = append(out, EvidenceRef{
				TraceID: b, Kind: "call", Seq: &seq,
				Function: row.B.Function, Realm: row.B.Realm,
				File: row.B.File, Line: row.B.Line,
				Confidence: "confirmed", Note: note + " (side B)",
			})
		}
	}
	return out
}

// StateCompareEvidence points each state delta at the change on each side
// where it exists.
func StateCompareEvidence(a, b string, report StateCompare) []EvidenceRef {
	out := make([]EvidenceRef, 0, len(report.Deltas))
	for _, d := range report.Deltas {
		switch d.Kind {
		case "only-in-a":
			out = append(out, EvidenceRef{
				TraceID: a, Kind: "state-change", Realm: d.Realm,
				StateChange: &StateChangeRef{Realm: d.Realm, Name: d.Name, Before: d.BeforeA, After: d.AfterA},
				Confidence:  "confirmed", Note: "state change exists in side A only",
			})
		case "only-in-b":
			out = append(out, EvidenceRef{
				TraceID: b, Kind: "state-change", Realm: d.Realm,
				StateChange: &StateChangeRef{Realm: d.Realm, Name: d.Name, Before: d.BeforeB, After: d.AfterB},
				Confidence:  "confirmed", Note: "state change exists in side B only",
			})
		default:
			out = append(out, EvidenceRef{
				TraceID: a, Kind: "state-change", Realm: d.Realm,
				StateChange: &StateChangeRef{Realm: d.Realm, Name: d.Name, Before: d.BeforeA, After: d.AfterA},
				OtherChange: &StateChangeRef{Realm: d.Realm, Name: d.Name, Before: d.BeforeB, After: d.AfterB},
				Confidence:  "confirmed", Note: "value differs between side A (traceId) and side B (otherStateChange)",
			})
		}
	}
	return out
}

// FindingsEvidence converts security findings to evidence references, keeping
// the confirmed/heuristic classification.
func FindingsEvidence(traceID string, findings []Finding) []EvidenceRef {
	out := make([]EvidenceRef, 0, len(findings))
	for _, f := range findings {
		ref := EvidenceRef{
			TraceID: traceID, Kind: "finding",
			Function: f.Evidence.Function, Realm: f.Evidence.Realm,
			File: f.Evidence.File, Line: f.Evidence.Line,
			Confidence: f.Confidence, Rule: f.Rule, Note: f.Title,
		}
		if f.Evidence.Seq != 0 || f.Evidence.Line == 0 {
			if f.Evidence.Seq != 0 {
				ref.Seq = IntPtr(f.Evidence.Seq)
			}
		}
		out = append(out, ref)
	}
	return out
}

// SourceLineAt returns the trimmed source line at file:line from a loaded
// source map keyed by realm then file base name. It returns "" when the file
// or line is not available; it never invents text.
func SourceLineAt(sources map[string]map[string]string, realm, file string, line uint64) string {
	if len(sources) == 0 || file == "" || line == 0 {
		return ""
	}
	base := path.Base(strings.ReplaceAll(file, "\\", "/"))
	find := func(r string) string {
		if text, ok := sources[r][base]; ok {
			lines := strings.Split(text, "\n")
			if int(line) >= 1 && int(line) <= len(lines) {
				return strings.TrimSpace(lines[line-1])
			}
		}
		return ""
	}
	if realm != "" {
		if got := find(realm); got != "" {
			return got
		}
	}
	for r := range sources {
		if got := find(r); got != "" {
			return got
		}
	}
	return ""
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}
