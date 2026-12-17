package analysis

import (
	"fmt"
	"sort"
	"strings"

	"github.com/realmlens/gnolens/trace"
)

// DiagnosisInput is the recorded data of one run. All fields come from the
// trace files on disk. Sources is optional: it maps realm to file base name to
// source text, loaded from the trace's source manifest.
type DiagnosisInput struct {
	TraceID string
	Meta    trace.RunMeta
	Calls   []trace.CallEvent
	Ops     []trace.OpStep
	Diffs   map[string]trace.StateDiff
	States  trace.CallStatesFile
	Sources map[string]map[string]string
	// LegacyError is the error text from the trace tree's error node, used
	// when an old trace has no run metadata file. HasErrorState is true when
	// an error state dump file exists. Together they let an old failing trace
	// still be diagnosed without inventing a panic message.
	LegacyError   string
	HasErrorState bool
}

// Diagnosis is an evidence-backed failure diagnosis. It is deterministic:
// every sentence comes from a recorded field, a rule result, or a source line.
// FailureType is one of: none, panic, out-of-gas, panic-and-out-of-gas,
// error (an old trace with an error state file and no message at all).
type Diagnosis struct {
	TraceID      string        `json:"traceId"`
	Failed       bool          `json:"failed"`
	FailureType  string        `json:"failureType"` // none, panic, out-of-gas, panic-and-out-of-gas
	Panic        string        `json:"panic,omitempty"`
	Summary      string        `json:"summary"`
	Gas          GasReport     `json:"gas"`
	Observations []string      `json:"observations"`
	Evidence     []EvidenceRef `json:"evidence"`
	Note         string        `json:"note"`
}

// Suggestion is one grounded recommendation. It is never a verified fix.
type Suggestion struct {
	Title          string        `json:"title"`
	Recommendation string        `json:"recommendation"`
	Basis          []EvidenceRef `json:"basis"`
	Label          string        `json:"label"`
	Confidence     string        `json:"confidence"`
}

// SuggestResult is the output of SuggestFixes.
type SuggestResult struct {
	TraceID     string        `json:"traceId"`
	Suggestions []Suggestion  `json:"suggestions"`
	Evidence    []EvidenceRef `json:"evidence"`
	Note        string        `json:"note"`
}

const (
	fixLabel     = "recommendation, not a verified fix"
	fixNote      = "Suggestions are recommendations grounded in the recorded trace and local source. They are not verified fixes; apply and test them yourself."
	diagnoseNote = "Diagnosis uses only recorded trace data, rule results and local source lines. Missing values are not guessed and no model is called."
)

// Diagnose explains a recorded run from its evidence.
func Diagnose(in DiagnosisInput) Diagnosis {
	gas := AnalyzeGas(in.Ops, GasOptions{TotalGas: in.Meta.GasUsed, Metered: in.Meta.Metered, TopN: 5})
	panicText := strings.TrimSpace(in.Meta.Panic)
	legacyText := strings.TrimSpace(in.LegacyError)
	usedLegacy := false
	if panicText == "" && legacyText != "" {
		panicText = legacyText
		usedLegacy = true
	}
	out := Diagnosis{
		TraceID:      in.TraceID,
		Failed:       panicText != "" || in.Meta.OutOfGas || in.HasErrorState,
		Panic:        panicText,
		Gas:          gas,
		Observations: []string{},
		Evidence:     []EvidenceRef{},
		Note:         diagnoseNote,
	}

	evidence := make([]EvidenceRef, 0, 32)
	observations := make([]string, 0, 8)

	// Failure type.
	switch {
	case panicText != "" && in.Meta.OutOfGas:
		out.FailureType = "panic-and-out-of-gas"
	case panicText != "":
		out.FailureType = "panic"
	case in.Meta.OutOfGas:
		out.FailureType = "out-of-gas"
	case in.HasErrorState:
		out.FailureType = "error"
	default:
		out.FailureType = "none"
	}

	// Last recorded operation: the closest trace fact to a failure.
	var lastOpEvidence *EvidenceRef
	if len(in.Ops) > 0 {
		last := in.Ops[len(in.Ops)-1]
		ref := EvidenceRef{
			TraceID:        in.TraceID,
			Kind:           "failure",
			OperationIndex: IntPtr(len(in.Ops) - 1),
			Function:       last.Function,
			Realm:          last.Realm,
			File:           last.File,
			Line:           last.Line,
			Note:           "last recorded operation before the run ended",
		}
		if gas.Metered {
			if g, ok := hotOpGas(gas, len(in.Ops)-1); ok {
				ref.GasMeasurement = MeasurementMetered
				ref.Gas = Int64Ptr(g)
			}
		}
		if out.Failed {
			observations = append(observations, fmt.Sprintf("Last recorded operation: %s at %s:%d in %s.", last.Op, last.File, last.Line, last.Function))
			lastOpEvidence = &ref
		}
	}

	if panicText != "" {
		if usedLegacy {
			observations = append(observations, fmt.Sprintf("The run failed with a panic: %q (read from the trace error node; this old trace has no run metadata).", panicText))
			evidence = append(evidence, EvidenceRef{
				TraceID: in.TraceID, Kind: "failure", Confidence: "confirmed",
				Note: "panic text from the recorded trace error node; no run metadata file exists for this trace",
			})
		} else {
			observations = append(observations, fmt.Sprintf("The run failed with a panic: %q.", panicText))
		}
		if lastOpEvidence != nil {
			evidence = append(evidence, *lastOpEvidence)
		}
	} else if in.HasErrorState {
		observations = append(observations, "The trace has an error state dump file, which is written only when a run fails, but it carries no panic text and the trace has no run metadata.")
		evidence = append(evidence, EvidenceRef{
			TraceID: in.TraceID, Kind: "failure", Confidence: "confirmed",
			Note: "error state file exists; old trace without run metadata or error text",
		})
	}
	if in.Meta.OutOfGas {
		if gas.Metered {
			observations = append(observations, fmt.Sprintf("The run ran out of gas at limit %d, with %d gas consumed.", in.Meta.GasLimit, in.Meta.GasUsed))
			used := in.Meta.GasUsed
			evidence = append(evidence, EvidenceRef{
				TraceID: in.TraceID, Kind: "failure",
				Gas: Int64Ptr(used), GasMeasurement: MeasurementMeta,
				Note: fmt.Sprintf("gas limit %d, gas used %d, outOfGas flag set in run metadata", in.Meta.GasLimit, in.Meta.GasUsed),
			})
		} else {
			observations = append(observations, "The run reports out of gas, but no gas meter data is present in the run metadata.")
		}
	}
	if !in.Meta.Metered {
		observations = append(observations, "No gas meter ran on this trace; gas cost is not claimed.")
		evidence = append(evidence, EvidenceRef{
			TraceID: in.TraceID, Kind: "gas-meta", GasMeasurement: MeasurementUnmetered,
			Note: "run metadata has metered=false",
		})
	} else {
		observations = append(observations, fmt.Sprintf("Gas measured by the VM gas meter: %d used (limit %d).", in.Meta.GasUsed, in.Meta.GasLimit))
		if len(gas.ByFunction) > 0 {
			top := gas.ByFunction[0]
			observations = append(observations, fmt.Sprintf("Top gas function: %s in %s with %d gas (%.1f%% of the measured total).", top.Function, top.Realm, top.Gas, top.Share))
		}
		if len(gas.ByRealm) > 0 {
			top := gas.ByRealm[0]
			observations = append(observations, fmt.Sprintf("Top gas realm: %s with %d gas (%.1f%%).", top.Realm, top.Gas, top.Share))
		}
	}

	// Recorded rule findings: trace rules only. Source rules are reported by
	// the security endpoint, not here.
	findings := CheckTrace(in.Calls, in.Meta.Panic, in.Diffs)
	for _, f := range findings {
		observations = append(observations, fmt.Sprintf("%s [%s]: %s", f.Title, f.Confidence, f.Message))
	}
	evidence = append(evidence, FindingsEvidence(in.TraceID, findings)...)

	// Gas hotspot evidence from the measured report.
	evidence = append(evidence, GasEvidence(in.TraceID, gas)...)

	// State change evidence: grouped by call when snapshots exist, else the
	// plain before/after diffs.
	if len(in.States.Snapshots) > 0 {
		evidence = append(evidence, StateEvidence(in.TraceID, GroupCallStates(in.States))...)
	} else {
		evidence = append(evidence, StateDiffsEvidence(in.TraceID, in.Diffs)...)
	}

	out.Observations = observations
	out.Evidence = evidence
	out.Summary = diagnosisSummary(out, gas, in)
	return out
}

// hotOpGas returns the measured gas of the hot op at index when that operation
// is in the listed hot ops. Gas is omitted from evidence when the operation was
// not in the list, because 0 would be read as a measurement.
func hotOpGas(r GasReport, index int) (int64, bool) {
	for _, op := range r.HotOps {
		if op.Index == index {
			return op.Gas, true
		}
	}
	return 0, false
}

func diagnosisSummary(d Diagnosis, gas GasReport, in DiagnosisInput) string {
	if !d.Failed {
		if gas.Metered {
			return fmt.Sprintf("The recorded run completed without a recorded panic or out-of-gas flag. Gas measured: %d.", in.Meta.GasUsed)
		}
		return "The recorded run completed without a recorded panic or out-of-gas flag. No gas meter ran."
	}
	parts := make([]string, 0, 3)
	switch d.FailureType {
	case "panic":
		parts = append(parts, fmt.Sprintf("The run failed with a panic: %q.", d.Panic))
	case "out-of-gas":
		parts = append(parts, "The run failed because it ran out of gas.")
	case "panic-and-out-of-gas":
		parts = append(parts, fmt.Sprintf("The run failed with a panic (%q) and an out-of-gas flag.", d.Panic))
	case "error":
		parts = append(parts, "The run failed: an error state dump was recorded, but the trace has no error text or run metadata.")
	}
	stateCount := 0
	for _, diff := range in.Diffs {
		stateCount += len(diff.Changes)
	}
	if stateCount > 0 {
		parts = append(parts, fmt.Sprintf("%d package state value(s) changed in the local store before the run ended.", stateCount))
	}
	if gas.Metered {
		parts = append(parts, fmt.Sprintf("Gas measured by the VM gas meter: %d used.", in.Meta.GasUsed))
	} else {
		parts = append(parts, "No gas meter ran on this trace.")
	}
	return strings.Join(parts, " ")
}

// SuggestFixes builds recommendations grounded in recorded evidence. Every
// suggestion has at least one evidence reference and is labelled as a
// recommendation, not a verified fix.
func SuggestFixes(in DiagnosisInput) SuggestResult {
	out := SuggestResult{
		TraceID:     in.TraceID,
		Suggestions: []Suggestion{},
		Evidence:    []EvidenceRef{},
		Note:        fixNote,
	}
	diag := Diagnose(in)
	gas := diag.Gas
	add := func(title, text string, basis ...EvidenceRef) {
		clean := make([]EvidenceRef, 0, len(basis))
		for _, ref := range basis {
			if len(ref.SourceLine) == 0 && ref.Kind != "gas-meta" && ref.TraceID != "" {
				// keep; source line filled below where available
			}
			clean = append(clean, ref)
		}
		out.Suggestions = append(out.Suggestions, Suggestion{
			Title:          title,
			Recommendation: text,
			Basis:          clean,
			Label:          fixLabel,
			Confidence:     "recommendation",
		})
	}

	// Reusable evidence: last operation before failure.
	var lastOp *EvidenceRef
	if len(in.Ops) > 0 {
		last := in.Ops[len(in.Ops)-1]
		ref := EvidenceRef{
			TraceID:        in.TraceID,
			Kind:           "operation",
			OperationIndex: IntPtr(len(in.Ops) - 1),
			Function:       last.Function,
			Realm:          last.Realm,
			File:           last.File,
			Line:           last.Line,
			Note:           "last recorded operation before the run ended",
		}
		if gas.Metered {
			if g, ok := hotOpGas(gas, len(in.Ops)-1); ok {
				ref.Gas = Int64Ptr(g)
				ref.GasMeasurement = MeasurementMetered
			}
		}
		fillSourceLine(&ref, in.Sources)
		lastOp = &ref
	}

	if in.Meta.OutOfGas {
		if gas.Metered {
			basis := make([]EvidenceRef, 0, 2)
			basis = append(basis, EvidenceRef{
				TraceID: in.TraceID, Kind: "failure",
				Gas: Int64Ptr(in.Meta.GasUsed), GasMeasurement: MeasurementMeta,
				Note: fmt.Sprintf("out of gas: limit %d, used %d", in.Meta.GasLimit, in.Meta.GasUsed),
			})
			if len(gas.HotOps) > 0 {
				op := gas.HotOps[0]
				basis = append(basis, EvidenceRef{
					TraceID: in.TraceID, Kind: "operation",
					OperationIndex: IntPtr(op.Index), Function: op.Function, Realm: op.Realm,
					File: op.File, Line: op.Line, Gas: Int64Ptr(op.Gas),
					GasMeasurement: MeasurementMetered, Note: "highest gas operation in the measured run",
				})
			}
			text := fmt.Sprintf("The meter hit its limit (%d used of %d). Raise the limit for a diagnostic rerun, and reduce the work in the highest gas operation", in.Meta.GasUsed, in.Meta.GasLimit)
			if len(gas.HotOps) > 0 {
				op := gas.HotOps[0]
				text += fmt.Sprintf(": %s at %s:%d in %s", op.Op, op.File, op.Line, op.Function)
			}
			add("Out-of-gas failure", text+". This is a starting point, not a verified fix.", basis...)
		} else {
			add("Out-of-gas failure without meter data", "Run metadata reports out of gas but has no meter readings. Re-run with -meter -ops to get measured gas evidence before tuning the gas limit.", EvidenceRef{
				TraceID: in.TraceID, Kind: "gas-meta", GasMeasurement: MeasurementUnmetered,
				Note: "outOfGas flag set while metered=false",
			})
		}
	}

	if strings.TrimSpace(diag.Panic) != "" {
		if lastOp != nil {
			text := fmt.Sprintf("The run panicked with %q. Start at %s:%d in %s (%s), the last recorded operation before failure.",
				diag.Panic, lastOp.File, lastOp.Line, lastOp.Function, lastOp.Realm)
			if lastOp.SourceLine != "" {
				text += fmt.Sprintf(" Recorded source line: `%s`.", lastOp.SourceLine)
			}
			text += " Check that line and its inputs; this is a recommendation, not a verified fix."
			add("Panic location", text, *lastOp)
		} else {
			note := fmt.Sprintf("recorded panic text: %s", diag.Panic)
			if strings.TrimSpace(in.Meta.Panic) == "" {
				note += " (from the trace error node; no run metadata)"
			}
			add("Panic without operation record", fmt.Sprintf("The run panicked with %q, but no operation record exists to locate the failing line. Re-run with -ops to capture source locations.", diag.Panic), EvidenceRef{
				TraceID: in.TraceID, Kind: "failure", Confidence: "confirmed",
				Note: note,
			})
		}
	}

	// Legacy error state with no text: ask for a re-run with current gnolens.
	if strings.TrimSpace(in.Meta.Panic) == "" && strings.TrimSpace(in.LegacyError) == "" && in.HasErrorState {
		add("Legacy failing trace without error text", "This trace has an error state dump but no error text or run metadata. Re-run with the current gnolens to capture the panic text, operation record and run metadata; this is a recommendation, not a verified fix.", EvidenceRef{
			TraceID: in.TraceID, Kind: "failure", Confidence: "confirmed",
			Note: "error state file exists; no error text or run metadata in this old trace",
		})
	}

	// State changes before failure.
	changedRealmCount, stateCount := 0, 0
	for _, diff := range in.Diffs {
		if len(diff.Changes) > 0 {
			changedRealmCount++
			stateCount += len(diff.Changes)
		}
	}
	if diag.Failed && stateCount > 0 {
		var basisRefs []EvidenceRef
		if len(in.States.Snapshots) > 0 {
			groups := GroupCallStates(in.States)
			refs := StateEvidence(in.TraceID, groups)
			if len(refs) > 3 {
				refs = refs[:3]
			}
			basisRefs = append(basisRefs, refs...)
		} else {
			refs := StateDiffsEvidence(in.TraceID, in.Diffs)
			if len(refs) > 3 {
				refs = refs[:3]
			}
			basisRefs = append(basisRefs, refs...)
		}
		if len(basisRefs) > 0 {
			add("State changed before failure", fmt.Sprintf("%d package state value(s) changed in %d realm(s) before the run ended. On chain a failed transaction does not commit its writes; check the local diff to confirm the partial writes are only local and review the order of writes versus the failing call.", stateCount, changedRealmCount), basisRefs...)
		}
	}

	// Confirmed cross-realm calls: review boundary.
	cross := make([]EvidenceRef, 0)
	for _, f := range CheckTrace(in.Calls, "", nil) {
		if f.Rule == RuleCrossRealmCall {
			ref := EvidenceRef{
				TraceID: in.TraceID, Kind: "finding", Rule: f.Rule,
				Realm: f.Evidence.Realm, Function: f.Evidence.Function,
				File: f.Evidence.File, Line: f.Evidence.Line,
				Confidence: f.Confidence, Note: f.Title,
			}
			if f.Evidence.Seq != 0 {
				ref.Seq = IntPtr(f.Evidence.Seq)
			}
			fillSourceLine(&ref, in.Sources)
			cross = append(cross, ref)
		}
	}
	if len(cross) > 0 {
		first := cross[0]
		text := fmt.Sprintf("The trace confirms %d cross-realm call(s). Review the caller at %s:%d and the input validation and access checks in %s.%s.",
			len(cross), first.File, first.Line, first.Realm, first.Function)
		basis := cross
		if len(basis) > 3 {
			basis = basis[:3]
		}
		add("Review cross-realm boundary", text+" This is a recommendation, not a verified fix.", basis...)
	}

	// Heuristic static findings on local source.
	if len(in.Sources) > 0 {
		realms := make([]string, 0, len(in.Sources))
		for r := range in.Sources {
			realms = append(realms, r)
		}
		sort.Strings(realms)
		heuristic := make([]EvidenceRef, 0)
		for _, realm := range realms {
			finds, err := CheckSource(in.Sources[realm], realm)
			if err != nil {
				continue
			}
			for _, f := range finds {
				if f.Confidence != "heuristic" {
					continue
				}
				ref := EvidenceRef{
					TraceID: in.TraceID, Kind: "finding", Rule: f.Rule,
					Realm: f.Evidence.Realm, Function: f.Evidence.Function,
					File: f.Evidence.File, Line: f.Evidence.Line,
					Confidence: "heuristic", Note: f.Title,
				}
				fillSourceLine(&ref, in.Sources)
				heuristic = append(heuristic, ref)
			}
		}
		if len(heuristic) > 0 {
			basis := heuristic
			if len(basis) > 3 {
				basis = basis[:3]
			}
			first := heuristic[0]
			text := fmt.Sprintf("Source analysis raised %d heuristic warning(s). Review the first: %s at %s:%d in %s. These are static patterns, not confirmed bugs.",
				len(heuristic), first.Rule, first.File, first.Line, first.Function)
			if first.SourceLine != "" {
				text += fmt.Sprintf(" Recorded source line: `%s`.", first.SourceLine)
			}
			add("Review heuristic source warnings", text, basis...)
		}
	}

	// Gas optimization when metered and a top function exists.
	if gas.Metered && len(gas.HotOps) > 0 {
		op := gas.HotOps[0]
		ref := EvidenceRef{
			TraceID: in.TraceID, Kind: "operation",
			OperationIndex: IntPtr(op.Index), Function: op.Function, Realm: op.Realm,
			File: op.File, Line: op.Line, Gas: Int64Ptr(op.Gas),
			GasMeasurement: MeasurementMetered,
			Note:           "highest gas operation in the measured run",
		}
		fillSourceLine(&ref, in.Sources)
		text := fmt.Sprintf("Measured gas: the highest cost is %s at %s:%d in %s with %d gas. Inspect that operation and the loop or call around it for avoidable work.",
			op.Op, op.File, op.Line, op.Function, op.Gas)
		if ref.SourceLine != "" {
			text += fmt.Sprintf(" Recorded source line: `%s`.", ref.SourceLine)
		}
		add("Inspect the highest gas operation", text+" This is a recommendation, not a verified fix.", ref)
	}

	// Unmetered trace: no gas claim is made.
	if !in.Meta.Metered && len(in.Ops) > 0 {
		add("Measure gas before tuning", "This trace has no gas meter readings. Re-run with `gnolens -meter -ops` to get a measured gas breakdown; no gas cost is claimed from zero readings.", EvidenceRef{
			TraceID: in.TraceID, Kind: "gas-meta", GasMeasurement: MeasurementUnmetered,
			Note: "run metadata has metered=false",
		})
	}

	evidence := make([]EvidenceRef, 0, 16)
	for _, s := range out.Suggestions {
		evidence = append(evidence, s.Basis...)
	}
	out.Evidence = evidence
	if len(out.Suggestions) == 0 {
		out.Note = fixNote + " No evidence-based suggestion was produced for this trace."
	}
	return out
}

func fillSourceLine(ref *EvidenceRef, sources map[string]map[string]string) {
	if ref == nil || ref.File == "" || ref.Line == 0 || len(sources) == 0 {
		return
	}
	ref.SourceLine = SourceLineAt(sources, ref.Realm, ref.File, ref.Line)
}
