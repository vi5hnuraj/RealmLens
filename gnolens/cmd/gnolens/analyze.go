package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/realmlens/gnolens/analysis"
	"github.com/realmlens/gnolens/trace"
)

// analyzeCommand prints one analysis report as JSON. It reads recorded trace
// files only; nothing is re-executed. Every response has a traceId, a source
// label and an evidence array.
func analyzeCommand(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("analyze", flag.ContinueOnError)
	dir := fs.String("dir", "realmlens-traces", "trace directory")
	kind := fs.String("kind", "", "gas, state, calls, statediff, security, diagnosis, suggest-fix")
	id := fs.String("id", "", "trace id for single-trace kinds")
	a := fs.String("a", "", "first trace id for comparison kinds")
	b := fs.String("b", "", "second trace id for comparison kinds")
	top := fs.Int("top", 10, "number of expensive operations for gas")
	realm := fs.String("realm", "", "restrict source security rules to one realm")
	maxEvidence := fs.Int("max-evidence", 200, "cap on returned evidence references")
	loadSources := fs.Bool("sources", true, "load .gno files from the trace source manifest")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *maxEvidence <= 0 {
		*maxEvidence = 200
	}
	k := strings.ToLower(strings.TrimSpace(*kind))
	finish := func(m map[string]any, refs []analysis.EvidenceRef, notes []string) error {
		kept, total, truncated := analysis.CapEvidence(refs, *maxEvidence)
		m["evidence"] = kept
		m["evidenceTotal"] = total
		m["evidenceTruncated"] = truncated
		if len(notes) > 0 {
			m["notes"] = notes
		}
		body, err := json.MarshalIndent(m, "", "  ")
		if err != nil {
			return err
		}
		_, err = out.Write(append(body, '\n'))
		return err
	}

	switch k {
	case "gas":
		if strings.TrimSpace(*id) == "" {
			return fmt.Errorf("gas analysis needs -id")
		}
		ops, notes, err := loadRunOpsNotes(*dir, *id)
		if err != nil {
			return err
		}
		meta, hasMeta, err := loadRunMetaFor(*dir, *id)
		if err != nil {
			return err
		}
		if !hasMeta {
			notes = append(notes, "No run metadata file: the run is treated as unmetered.")
		}
		if len(ops) == 0 {
			notes = append(notes, "Trace has no operation record. Re-run gnolens with -ops to record operations.")
		}
		report := analysis.AnalyzeGas(ops, analysis.GasOptions{
			TotalGas: meta.GasUsed,
			Metered:  meta.Metered,
			TopN:     *top,
		})
		measurement := "unmetered"
		if report.Metered {
			measurement = "measured"
		}
		refs := analysis.GasEvidence(*id, report)
		m := map[string]any{
			"traceId": *id, "kind": "gas", "measurement": measurement,
			"metered": report.Metered, "source": report.Source,
			"totalGas": report.TotalGas, "attributedGas": report.AttributedGas,
			"opCount": report.OpCount, "byRealm": report.ByRealm,
			"byFunction": report.ByFunction, "hotOps": report.HotOps,
			"note": report.Note,
		}
		if report.Metered {
			m["meter"] = "GnoVM gas meter (gnolens -meter)"
			m["gasLimit"] = meta.GasLimit
			m["gasUsed"] = meta.GasUsed
		}
		return finish(m, refs, notes)

	case "state":
		if strings.TrimSpace(*id) == "" {
			return fmt.Errorf("state analysis needs -id")
		}
		diffs, err := loadRunDiffs(*dir, *id)
		if err != nil {
			return err
		}
		notes := []string{}
		doc, hasSnapshots, err := loadCallStatesFor(*dir, *id)
		if err != nil {
			return err
		}
		m := map[string]any{"traceId": *id, "kind": "state"}
		if !hasSnapshots || len(doc.Snapshots) == 0 {
			m["available"] = false
			m["reason"] = "No call-boundary snapshots in this trace. Re-run gnolens with -callstates to group changes by call."
			groups := analysis.StateGroups{Groups: []analysis.StateGroup{}, Note: "call-state snapshots not recorded"}
			m["groups"] = groups.Groups
			m["changeCount"] = 0
			m["snapshotCount"] = 0
			m["fallbackDiffs"] = diffs
			refs := analysis.StateDiffsEvidence(*id, diffs)
			return finish(m, refs, notes)
		}
		groups := analysis.GroupCallStates(doc)
		m["available"] = true
		m["groups"] = groups.Groups
		m["changeCount"] = groups.ChangeCount
		m["snapshotCount"] = groups.SnapshotCount
		m["truncated"] = groups.Truncated
		m["note"] = groups.Note
		m["fallbackDiffs"] = diffs
		refs := analysis.StateEvidence(*id, groups)
		return finish(m, refs, notes)

	case "calls":
		if strings.TrimSpace(*a) == "" || strings.TrimSpace(*b) == "" {
			return fmt.Errorf("calls comparison needs -a and -b")
		}
		if *a == *b {
			return fmt.Errorf("calls comparison needs two different trace ids")
		}
		ca, na, err := loadCallsFor(*dir, *a)
		if err != nil {
			return err
		}
		cb, nb, err := loadCallsFor(*dir, *b)
		if err != nil {
			return err
		}
		notes := append(na, nb...)
		report := analysis.CompareCalls(ca, cb)
		report.A, report.B = *a, *b
		refs := analysis.CallCompareEvidence(*a, *b, report)
		m := map[string]any{
			"kind": "calls", "traceA": *a, "traceB": *b,
			"callsA": report.CallsA, "callsB": report.CallsB,
			"same": report.Same, "inserted": report.Inserted, "removed": report.Removed,
			"changed": report.Changed, "firstDivergence": report.FirstDivergence,
			"rows": report.Rows, "truncated": report.Truncated,
			"strategy": report.Strategy, "note": report.Note,
			"source": "function entries from the recorded VM call records; nothing was re-run",
		}
		return finish(m, refs, notes)

	case "statediff":
		if strings.TrimSpace(*a) == "" || strings.TrimSpace(*b) == "" {
			return fmt.Errorf("statediff comparison needs -a and -b")
		}
		if *a == *b {
			return fmt.Errorf("statediff comparison needs two different trace ids")
		}
		da, err := loadRunDiffs(*dir, *a)
		if err != nil {
			return err
		}
		db, err := loadRunDiffs(*dir, *b)
		if err != nil {
			return err
		}
		report := analysis.CompareStateDiffs(da, db)
		refs := analysis.StateCompareEvidence(*a, *b, report)
		m := map[string]any{
			"kind": "statediff", "traceA": *a, "traceB": *b,
			"realms": report.Realms, "deltas": report.Deltas,
			"onlyInA": report.OnlyInA, "onlyInB": report.OnlyInB,
			"differs": report.Differs, "same": report.Same,
			"note":   report.Note,
			"source": "state diff files from the recorded runs; nothing was re-run",
		}
		return finish(m, refs, []string{})

	case "security":
		if strings.TrimSpace(*id) == "" {
			return fmt.Errorf("security analysis needs -id")
		}
		in, notes, err := loadDiagnosisInput(*dir, *id, *loadSources)
		if err != nil {
			return err
		}
		notes = append(notes, loadNotes(*dir, *id)...)
		traceFindings := analysis.CheckTrace(in.Calls, in.Meta.Panic, in.Diffs)
		sourceFindings := []analysis.Finding{}
		realms := make([]string, 0, len(in.Sources))
		for r := range in.Sources {
			if *realm != "" && r != *realm {
				continue
			}
			realms = append(realms, r)
		}
		sort.Strings(realms)
		if len(realms) == 0 && *loadSources {
			notes = append(notes, "No local source files were found; static rules were skipped. Only trace rules ran.")
		}
		for _, r := range realms {
			finds, err := analysis.CheckSource(in.Sources[r], r)
			if err != nil {
				notes = append(notes, fmt.Sprintf("Source rules skipped for %s: %v", r, err))
				continue
			}
			sourceFindings = append(sourceFindings, finds...)
		}
		all := append([]analysis.Finding{}, traceFindings...)
		all = append(all, sourceFindings...)
		confirmed, heuristic := 0, 0
		for _, f := range all {
			if f.Confidence == "confirmed" {
				confirmed++
			} else {
				heuristic++
			}
		}
		refs := analysis.FindingsEvidence(*id, all)
		m := map[string]any{
			"traceId": *id, "kind": "security",
			"findings":    all,
			"counts":      map[string]int{"confirmed": confirmed, "heuristic": heuristic},
			"realmFilter": *realm,
			"source":      "trace rules over the recorded run; source rules over local .gno files when present",
		}
		return finish(m, refs, notes)

	case "diagnosis":
		if strings.TrimSpace(*id) == "" {
			return fmt.Errorf("diagnosis needs -id")
		}
		in, notes, err := loadDiagnosisInput(*dir, *id, false)
		if err != nil {
			return err
		}
		notes = append(notes, loadNotes(*dir, *id)...)
		d := analysis.Diagnose(in)
		refs := d.Evidence
		m := map[string]any{
			"traceId": *id, "kind": "diagnosis",
			"failed": d.Failed, "failureType": d.FailureType, "panic": d.Panic,
			"summary": d.Summary, "observations": d.Observations,
			"gas": d.Gas, "note": d.Note,
			"source": "recorded trace data, rule results and source lines; no model was called",
		}
		return finish(m, refs, notes)

	case "suggest-fix":
		if strings.TrimSpace(*id) == "" {
			return fmt.Errorf("suggest-fix needs -id")
		}
		in, notes, err := loadDiagnosisInput(*dir, *id, *loadSources)
		if err != nil {
			return err
		}
		notes = append(notes, loadNotes(*dir, *id)...)
		res := analysis.SuggestFixes(in)
		refs := res.Evidence
		m := map[string]any{
			"traceId": *id, "kind": "suggest-fix",
			"suggestions": res.Suggestions, "note": res.Note,
			"source": "recommendations grounded in the recorded trace and local source; not verified fixes",
		}
		return finish(m, refs, notes)

	case "":
		return fmt.Errorf("analyze needs -kind")
	default:
		return fmt.Errorf("unknown analysis kind %q (want gas, state, calls, statediff, security, diagnosis, suggest-fix)", k)
	}
}

// loadRunOpsNotes reads the merged operation record and a note on a missing one.
func loadRunOpsNotes(dir, id string) ([]trace.OpStep, []string, error) {
	names, err := filepath.Glob(filepath.Join(dir, id+"_*_ops.json"))
	if err != nil {
		return nil, nil, err
	}
	ops, err := loadRunOps(dir, id)
	if err != nil {
		return nil, nil, err
	}
	notes := []string{}
	if len(names) == 0 || len(ops) == 0 {
		notes = append(notes, "No operation record in this trace; run gnolens with -ops to record operations.")
	}
	return ops, notes, nil
}

// loadRunMetaFor reads the first run metadata file of a trace id.
func loadRunMetaFor(dir, id string) (trace.RunMeta, bool, error) {
	names, err := filepath.Glob(filepath.Join(dir, id+"_*_run.json"))
	if err != nil {
		return trace.RunMeta{}, false, err
	}
	if len(names) == 0 {
		return trace.RunMeta{}, false, nil
	}
	sort.Strings(names)
	meta, err := trace.LoadRunMeta(names[0])
	if err != nil {
		return trace.RunMeta{}, false, err
	}
	return meta, true, nil
}

// loadCallsFor reads every call record of a trace id in file order.
func loadCallsFor(dir, id string) ([]trace.CallEvent, []string, error) {
	names, err := filepath.Glob(filepath.Join(dir, id+"_*_calls.json"))
	if err != nil {
		return nil, nil, err
	}
	sort.Strings(names)
	out := make([]trace.CallEvent, 0)
	for _, name := range names {
		part, err := trace.LoadCalls(name)
		if err != nil {
			return nil, nil, err
		}
		out = append(out, part...)
	}
	notes := []string{}
	if len(out) == 0 {
		notes = append(notes, "Trace has no call record; the call comparison has no calls for this side.")
	}
	return out, notes, nil
}

// loadCallStatesFor reads the call-boundary snapshots of a trace id.
func loadCallStatesFor(dir, id string) (trace.CallStatesFile, bool, error) {
	names, err := filepath.Glob(filepath.Join(dir, id+"_*_callstates.json"))
	if err != nil {
		return trace.CallStatesFile{}, false, err
	}
	if len(names) == 0 {
		return trace.CallStatesFile{}, false, nil
	}
	sort.Strings(names)
	doc, err := trace.LoadCallStates(names[0])
	if err != nil {
		return trace.CallStatesFile{}, false, err
	}
	return doc, true, nil
}

// loadLegacyError reads the error text from a trace tree's error node and
// reports whether an error state file exists. Old traces have no run metadata,
// so this is how their failure is read without inventing a message.
func loadLegacyError(dir, id string) (string, bool) {
	errFiles, _ := filepath.Glob(filepath.Join(dir, id+"_*_error.json"))
	hasErrorState := len(errFiles) > 0
	names, _ := filepath.Glob(filepath.Join(dir, id+"_*.json"))
	sort.Strings(names)
	errText := ""
	for _, name := range names {
		base := filepath.Base(name)
		if strings.HasSuffix(base, "_ops.json") || strings.HasSuffix(base, "_calls.json") ||
			strings.HasSuffix(base, "_run.json") || strings.HasSuffix(base, "_diff.json") ||
			strings.HasSuffix(base, "_error.json") || strings.HasSuffix(base, "_callstates.json") {
			continue
		}
		body, err := os.ReadFile(name)
		if err != nil {
			continue
		}
		var nodes []trace.TraceNode
		if err := json.Unmarshal(body, &nodes); err != nil {
			continue
		}
		var walk func([]trace.TraceNode)
		walk = func(ns []trace.TraceNode) {
			for _, n := range ns {
				if n.Step.Call && n.Step.File == "" && n.Step.Line == 0 && n.Step.Function != nil && strings.TrimSpace(*n.Step.Function) != "" {
					errText = strings.TrimSpace(*n.Step.Function)
				}
				walk(n.Children)
			}
		}
		walk(nodes)
	}
	return errText, hasErrorState
}

// loadNotes collects missing-file notes shared by diagnosis and suggest-fix.
func loadNotes(dir, id string) []string {
	notes := []string{}
	if _, has, _ := loadRunMetaFor(dir, id); !has {
		notes = append(notes, "No run metadata file: the run is treated as unmetered with no panic flag. Failure text, when present, is read from the trace error node.")
	}
	names, _ := filepath.Glob(filepath.Join(dir, id+"_*_ops.json"))
	if len(names) == 0 {
		notes = append(notes, "No operation record in this trace; operation-level evidence is not available.")
	}
	return notes
}

// loadManifestSources reads .gno files from the directories in the trace
// source manifest. It returns an empty map when no manifest exists.
func loadManifestSources(dir string) map[string]map[string]string {
	out := map[string]map[string]string{}
	raw, err := os.ReadFile(filepath.Join(dir, "realmlens-sources.json"))
	if err != nil {
		return out
	}
	var entries []struct {
		Realm string `json:"realm"`
		Dir   string `json:"dir"`
	}
	if err := json.Unmarshal(raw, &entries); err != nil {
		return out
	}
	for _, entry := range entries {
		if entry.Realm == "" || entry.Dir == "" {
			continue
		}
		files, err := filepath.Glob(filepath.Join(entry.Dir, "*.gno"))
		if err != nil {
			continue
		}
		sort.Strings(files)
		for _, f := range files {
			body, err := os.ReadFile(f)
			if err != nil {
				continue
			}
			if out[entry.Realm] == nil {
				out[entry.Realm] = map[string]string{}
			}
			out[entry.Realm][filepath.Base(f)] = string(body)
		}
	}
	return out
}

// loadDiagnosisInput gathers every recorded file for one trace id.
func loadDiagnosisInput(dir, id string, withSources bool) (analysis.DiagnosisInput, []string, error) {
	in := analysis.DiagnosisInput{TraceID: id}
	notes := []string{}
	meta, hasMeta, err := loadRunMetaFor(dir, id)
	if err != nil {
		return in, nil, err
	}
	if hasMeta {
		in.Meta = meta
	}
	ops, opNotes, err := loadRunOpsNotes(dir, id)
	if err != nil {
		return in, nil, err
	}
	in.Ops = ops
	notes = append(notes, opNotes...)
	calls, callNotes, err := loadCallsFor(dir, id)
	if err != nil {
		return in, nil, err
	}
	in.Calls = calls
	notes = append(notes, callNotes...)
	diffs, err := loadRunDiffs(dir, id)
	if err != nil {
		return in, nil, err
	}
	in.Diffs = diffs
	doc, hasStates, err := loadCallStatesFor(dir, id)
	if err != nil {
		return in, nil, err
	}
	if hasStates {
		in.States = doc
	}
	in.LegacyError, in.HasErrorState = loadLegacyError(dir, id)
	if withSources {
		in.Sources = loadManifestSources(dir)
	}
	return in, notes, nil
}
