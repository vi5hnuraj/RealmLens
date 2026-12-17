package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
	"github.com/realmlens/gnolens/vm"
)

// makeTraces runs real VM fixtures into one temp directory so every analysis
// command is tested against real recorded data.
func makeTraces(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	run := func(opts vm.Options, deps ...vm.Dependency) {
		opts.OutDir = dir
		opts.Stdout = io.Discard
		opts.Deps = deps
		if opts.MaxSteps == 0 {
			opts.MaxSteps = 100_000
		}
		if _, err := vm.Run(opts); err != nil {
			t.Fatalf("run %s: %v", opts.TxID, err)
		}
	}
	bank := vm.Dependency{PkgPath: "gno.land/r/demo/rlbank", Dir: filepath.Join("..", "..", "testdata", "rlbank")}
	run(vm.Options{
		PkgDir: filepath.Join("..", "..", "testdata", "rlmain"), PkgPath: "gno.land/r/demo/rlmain",
		TxID: "an", Ops: true, Metered: true, CallStates: true,
	}, bank)
	// Same run without call-state snapshots: the old trace format.
	run(vm.Options{
		PkgDir: filepath.Join("..", "..", "testdata", "rlmain"), PkgPath: "gno.land/r/demo/rlmain",
		TxID: "old", Ops: true, Metered: true,
	}, bank)
	// Unmetered run.
	run(vm.Options{
		PkgDir: filepath.Join("..", "..", "testdata", "execclean"), PkgPath: "gno.land/r/demo/execclean",
		TxID: "au", Ops: true,
	})
	// Failing run: an uncaught panic in a metered run.
	run(vm.Options{
		PkgDir: filepath.Join("..", "..", "testdata", "execpanic"), PkgPath: "gno.land/r/demo/execpanic",
		TxID: "ap", Ops: true, Metered: true, CallStates: true,
	})
	return dir
}

func runAnalyze(t *testing.T, dir string, args ...string) map[string]any {
	t.Helper()
	var buf bytes.Buffer
	full := append([]string{"-dir", dir}, args...)
	if err := analyzeCommand(full, &buf); err != nil {
		t.Fatalf("analyze %v: %v", args, err)
	}
	var out map[string]any
	if err := json.Unmarshal(buf.Bytes(), &out); err != nil {
		t.Fatalf("analyze %v returned invalid JSON: %v", args, err)
	}
	return out
}

func asList(v any) []any {
	if v == nil {
		return nil
	}
	if list, ok := v.([]any); ok {
		return list
	}
	return nil
}

func strField(m map[string]any, key string) string {
	if s, ok := m[key].(string); ok {
		return s
	}
	return ""
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return nil
}

func loadAllOps(t *testing.T, dir, id string) []trace.OpStep {
	t.Helper()
	ops, err := loadRunOps(dir, id)
	if err != nil {
		t.Fatalf("load ops %s: %v", id, err)
	}
	return ops
}

// Gas evidence on a real metered run points at operations that exist and carry
// the same measured location and gas cost.
func TestAnalyzeGasEvidenceAccuracy(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "gas", "-id", "an", "-top", "5")
	if out["measurement"] != "measured" || out["metered"] != true {
		t.Fatalf("gas header=%+v", out)
	}
	ops := loadAllOps(t, dir, "an")
	hot := asList(out["hotOps"])
	if len(hot) == 0 || len(hot) > 5 {
		t.Fatalf("hotOps=%d, want 1..5", len(hot))
	}
	evidence := asList(out["evidence"])
	if len(evidence) == 0 {
		t.Fatal("no gas evidence")
	}
	hotByIndex := map[int]float64{}
	for _, h := range hot {
		m := asMap(h)
		hotByIndex[int(m["index"].(float64))] = m["gas"].(float64)
	}
	for _, e := range evidence {
		ref := asMap(e)
		if ref["traceId"] != "an" || ref["kind"] != "operation" {
			t.Fatalf("evidence=%+v", ref)
		}
		idx := int(ref["operationIndex"].(float64))
		if idx < 0 || idx >= len(ops) {
			t.Fatalf("operation index %d out of range (%d ops)", idx, len(ops))
		}
		step := ops[idx]
		if strField(ref, "file") != step.File || int(ref["line"].(float64)) != int(step.Line) ||
			strField(ref, "function") != step.Function || strField(ref, "realm") != step.Realm {
			t.Fatalf("evidence %+v does not match op %+v", ref, step)
		}
		if gas, ok := hotByIndex[idx]; !ok || ref["gas"].(float64) != gas {
			t.Fatalf("evidence gas %v does not match hot op gas %v", ref["gas"], gas)
		}
		if !strings.HasPrefix(ref["gasMeasurement"].(string), "measured:") {
			t.Fatalf("gasMeasurement=%v", ref["gasMeasurement"])
		}
	}
	// The real cross-realm run charges both realms.
	realms := asList(out["byRealm"])
	if len(realms) < 2 {
		t.Fatalf("byRealm=%+v, want both realms", realms)
	}
}

// An unmetered trace reports no cost, and its evidence has no operation gas.
func TestAnalyzeGasUnmetered(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "gas", "-id", "au")
	if out["measurement"] != "unmetered" || out["metered"] != false {
		t.Fatalf("header=%+v", out)
	}
	if len(asList(out["byRealm"])) != 0 || len(asList(out["hotOps"])) != 0 {
		t.Fatalf("unmetered must have no shares: %+v", out)
	}
	evidence := asList(out["evidence"])
	if len(evidence) != 1 {
		t.Fatalf("unmetered evidence=%+v", evidence)
	}
	ref := asMap(evidence[0])
	if ref["kind"] != "gas-meta" || ref["gas"] != nil || !strings.Contains(ref["gasMeasurement"].(string), "unmetered") {
		t.Fatalf("unmetered evidence=%+v", ref)
	}
}

// A trace with no operation record returns an empty breakdown with a note,
// not an error.
func TestAnalyzeGasWithoutOps(t *testing.T) {
	dir := t.TempDir()
	// Pick a fixture trace that exists but has no ops: write only a run meta.
	tx := "noops"
	meta := trace.RunMeta{FormatVersion: 1, TraceID: tx, Package: "gno.land/r/demo/x", Metered: true, GasUsed: 10}
	if err := trace.SaveRunMeta(meta, filepath.Join(dir, trace.RunFileName(tx, 0, "gno.land~r~demo~x"))); err != nil {
		t.Fatal(err)
	}
	out := runAnalyze(t, dir, "-kind", "gas", "-id", tx)
	if out["opCount"].(float64) != 0 || out["measurement"] != "unmetered" {
		t.Fatalf("no-ops output=%+v", out)
	}
	notes := asList(out["notes"])
	if len(notes) == 0 || !strings.Contains(strings.Join(toStrings(notes), " "), "No operation record") {
		t.Fatalf("notes=%v", notes)
	}
}

func toStrings(v []any) []string {
	out := make([]string, 0, len(v))
	for _, x := range v {
		if s, ok := x.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// Call-boundary state grouping cites each change at the snapshot where it was
// observed, and the value matches the recorded snapshot.
func TestAnalyzeStateGroupedEvidenceAccuracy(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "state", "-id", "an")
	if out["available"] != true || out["changeCount"].(float64) == 0 {
		t.Fatalf("state output=%+v", out)
	}
	doc, ok, err := loadCallStatesFor(dir, "an")
	if err != nil || !ok {
		t.Fatalf("load call states: %v", err)
	}
	bySeq := map[int]trace.CallStateSnapshot{}
	for _, s := range doc.Snapshots {
		bySeq[s.Seq] = s
	}
	sawBankTen := false
	for _, e := range asList(out["evidence"]) {
		ref := asMap(e)
		if ref["kind"] != "state-change" || ref["confidence"] != "confirmed" {
			t.Fatalf("state evidence=%+v", ref)
		}
		ch := asMap(ref["stateChange"])
		seq := int(ref["seq"].(float64))
		snap, ok := bySeq[seq]
		if !ok {
			t.Fatalf("evidence seq %d does not exist in call-state snapshots", seq)
		}
		realm := ch["realm"].(string)
		name := ch["name"].(string)
		if snap.Packages[realm][name] != ch["after"] {
			t.Fatalf("evidence after %q does not match snapshot value %q at seq %d", ch["after"], snap.Packages[realm][name], seq)
		}
		if realm == "gno.land/r/demo/rlbank" && name == "Total" && ch["after"] == "10" {
			sawBankTen = true
			if ref["function"] == "" || ref["realm"] == "" {
				t.Fatalf("grouped evidence has no call owner: %+v", ref)
			}
		}
	}
	if !sawBankTen {
		t.Fatal("bank Total=10 change missing from state evidence")
	}
}

// An old trace without call-state snapshots reports the missing grouping and
// falls back to the recorded diffs, never inventing a call boundary.
func TestAnalyzeStateFallbackWithoutSnapshots(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "state", "-id", "old")
	if out["available"] != false {
		t.Fatalf("old trace must report available=false: %+v", out)
	}
	if !strings.Contains(out["reason"].(string), "-callstates") {
		t.Fatalf("reason=%q", out["reason"])
	}
	if len(asList(out["groups"])) != 0 {
		t.Fatalf("fallback must have no call groups: %+v", out["groups"])
	}
	refs := asList(out["evidence"])
	if len(refs) == 0 {
		t.Fatal("fallback did not list the recorded state changes")
	}
	for _, e := range refs {
		ref := asMap(e)
		if ref["function"] != nil || ref["seq"] != nil {
			t.Fatalf("fallback evidence invented a call: %+v", ref)
		}
		if ref["stateChange"] == nil {
			t.Fatalf("fallback evidence has no state change: %+v", ref)
		}
	}
}

// Failure diagnosis on a real failing run points at real operations.
func TestAnalyzeDiagnosisFailedAndSuggest(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "diagnosis", "-id", "ap")
	if out["failed"] != true || out["failureType"] != "panic" {
		t.Fatalf("diagnosis header=%+v", out)
	}
	if !strings.Contains(out["summary"].(string), "panic") {
		t.Fatalf("summary=%q", out["summary"])
	}
	ops := loadAllOps(t, dir, "ap")
	for _, e := range asList(out["evidence"]) {
		ref := asMap(e)
		if idxRaw, ok := ref["operationIndex"]; ok {
			idx := int(idxRaw.(float64))
			if idx < 0 || idx >= len(ops) {
				t.Fatalf("diagnosis op index %d out of range (%d)", idx, len(ops))
			}
			if strField(ref, "file") != ops[idx].File || int(ref["line"].(float64)) != int(ops[idx].Line) {
				t.Fatalf("diagnosis evidence %+v does not match op %+v", ref, ops[idx])
			}
		}
	}

	fix := runAnalyze(t, dir, "-kind", "suggest-fix", "-id", "ap")
	suggestions := asList(fix["suggestions"])
	if len(suggestions) == 0 {
		t.Fatalf("no suggestions for failing run: %+v", fix)
	}
	sawPanic := false
	for _, s := range suggestions {
		m := asMap(s)
		if m["label"] != "recommendation, not a verified fix" || m["confidence"] != "recommendation" {
			t.Fatalf("suggestion not labelled: %+v", m)
		}
		basis := asList(m["basis"])
		if len(basis) == 0 {
			t.Fatalf("suggestion without basis: %+v", m)
		}
		if m["title"] == "Panic location" {
			sawPanic = true
			ref := asMap(basis[0])
			idx := int(ref["operationIndex"].(float64))
			if idx != len(ops)-1 {
				t.Fatalf("panic basis op=%d, want last op %d", idx, len(ops)-1)
			}
			if line, ok := ref["sourceLine"].(string); ok && line != "" {
				// Must be the real source line of that realm's file, read from
				// the same source manifest the analysis used.
				file := ops[idx].File
				text := readTestSource(t, dir, ops[idx].Realm, file)
				lines := strings.Split(text, "\n")
				if int(ops[idx].Line) < 1 || int(ops[idx].Line) > len(lines) {
					t.Fatalf("op line %d out of range for %s", ops[idx].Line, file)
				}
				want := strings.TrimSpace(lines[ops[idx].Line-1])
				if line != want {
					t.Fatalf("sourceLine %q != real line %q", line, want)
				}
			}
		}
	}
	if !sawPanic {
		t.Fatalf("no panic suggestion: %+v", suggestions)
	}
}

// An old failing trace (no run metadata) copied from the demo traces is
// diagnosed from its recorded error node, not treated as a success.
func TestAnalyzeLegacyFailingTrace(t *testing.T) {
	dir := t.TempDir()
	srcDir := filepath.Join("..", "..", "..", "realmlens-traces")
	pairs := [][2]string{
		{"demoerr_0_gno.land~r~demo~execpanic_0.json", "legacy_0_gno.land~r~demo~execpanic_0.json"},
		{"demoerr_0_gno.land~r~demo~execpanic_error.json", "legacy_0_gno.land~r~demo~execpanic_error.json"},
	}
	for _, pair := range pairs {
		body, err := os.ReadFile(filepath.Join(srcDir, pair[0]))
		if err != nil {
			t.Fatalf("read demo trace %s: %v", pair[0], err)
		}
		if err := os.WriteFile(filepath.Join(dir, pair[1]), body, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	out := runAnalyze(t, dir, "-kind", "diagnosis", "-id", "legacy")
	if out["failed"] != true || out["failureType"] != "panic" {
		t.Fatalf("legacy diagnosis=%+v", out)
	}
	if !strings.Contains(out["summary"].(string), "campaign vault is short by 10") {
		t.Fatalf("summary=%q", out["summary"])
	}
	sawErrorNode := false
	for _, e := range asList(out["evidence"]) {
		ref := asMap(e)
		if idx, ok := ref["operationIndex"]; ok {
			t.Fatalf("legacy trace has no ops, evidence must not cite index %v: %+v", idx, ref)
		}
		if ref["kind"] == "failure" && strings.Contains(strField(ref, "note"), "error node") {
			sawErrorNode = true
		}
	}
	if !sawErrorNode {
		t.Fatalf("no error-node evidence: %+v", out["evidence"])
	}

	fix := runAnalyze(t, dir, "-kind", "suggest-fix", "-id", "legacy")
	saw := false
	for _, s := range asList(fix["suggestions"]) {
		m := asMap(s)
		if m["title"] == "Panic without operation record" {
			saw = true
			basis := asMap(asList(m["basis"])[0])
			if _, ok := basis["operationIndex"]; ok {
				t.Fatalf("legacy suggestion invented an op index: %+v", basis)
			}
			if basis["file"] != nil || basis["line"] != nil {
				t.Fatalf("legacy suggestion invented a location: %+v", basis)
			}
		}
	}
	if !saw {
		t.Fatalf("no legacy panic suggestion: %+v", fix["suggestions"])
	}
}

// An error state file with no error node and no metadata is still a failure,
// reported as type "error" with a request to re-run.
func TestAnalyzeLegacyBareErrorState(t *testing.T) {
	dir := t.TempDir()
	for name, body := range map[string]string{
		"bare_0_pkg_0.json":     "[]",
		"bare_0_pkg_error.json": "{}",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	out := runAnalyze(t, dir, "-kind", "diagnosis", "-id", "bare")
	if out["failed"] != true || out["failureType"] != "error" {
		t.Fatalf("bare diagnosis=%+v", out)
	}
	fix := runAnalyze(t, dir, "-kind", "suggest-fix", "-id", "bare")
	suggestions := asList(fix["suggestions"])
	if len(suggestions) != 1 || asMap(suggestions[0])["title"] != "Legacy failing trace without error text" {
		t.Fatalf("bare suggestions=%+v", suggestions)
	}
}

// readTestSource returns the real source of realm's file from the trace's
// source manifest.
func readTestSource(t *testing.T, dir, realm, base string) string {
	t.Helper()
	sources := loadManifestSources(dir)
	text, ok := sources[realm][filepath.Base(base)]
	if !ok || text == "" {
		t.Fatalf("source %s for realm %s not found in manifest", base, realm)
	}
	return text
}

// Security findings keep confirmed and heuristic apart, and trace rules point
// at real call events.
func TestAnalyzeSecuritySeparatesConfidence(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "security", "-id", "an")
	counts := asMap(out["counts"])
	if counts["confirmed"].(float64) < 1 {
		t.Fatalf("no confirmed trace finding: %+v", out)
	}
	findings := asList(out["findings"])
	for _, f := range findings {
		m := asMap(f)
		if m["confidence"] != "confirmed" && m["confidence"] != "heuristic" {
			t.Fatalf("finding without classification: %+v", m)
		}
		if m["rule"] == "cross-realm-call" && m["confidence"] != "confirmed" {
			t.Fatalf("trace rule must be confirmed: %+v", m)
		}
	}
	// A realm filter restricts the static rules to that realm.
	filtered := runAnalyze(t, dir, "-kind", "security", "-id", "an", "-realm", "gno.land/r/demo/rlbank")
	for _, f := range asList(filtered["findings"]) {
		m := asMap(f)
		if m["confidence"] != "confirmed" {
			ev := asMap(m["evidence"])
			if ev["realm"] != "gno.land/r/demo/rlbank" {
				t.Fatalf("realm filter leaked a finding: %+v", m)
			}
		}
	}
}

// Call and state-diff comparisons cite both trace ids and return real rows.
func TestAnalyzeComparisons(t *testing.T) {
	dir := makeTraces(t)
	calls := runAnalyze(t, dir, "-kind", "calls", "-a", "an", "-b", "old")
	if calls["traceA"] != "an" || calls["traceB"] != "old" || calls["strategy"] != "exact" {
		t.Fatalf("calls header=%+v", calls)
	}
	if calls["callsA"].(float64) == 0 || calls["same"].(float64) == 0 {
		t.Fatalf("self-like comparison should align calls: %+v", calls)
	}
	for _, e := range asList(calls["evidence"]) {
		ref := asMap(e)
		if ref["traceId"] != "an" && ref["traceId"] != "old" {
			t.Fatalf("call evidence trace id=%+v", ref)
		}
	}

	same := runAnalyze(t, dir, "-kind", "statediff", "-a", "an", "-b", "an2missing")
	// Missing second trace gives empty state on B: every side-A change is only-in-a.
	if same["onlyInA"].(float64) == 0 {
		t.Fatalf("statediff=%+v", same)
	}
	identical := runAnalyze(t, dir, "-kind", "statediff", "-a", "an", "-b", "old")
	if identical["differs"].(float64) != 0 || identical["same"].(float64) == 0 {
		t.Fatalf("identical state diffs=%+v", identical)
	}
	for _, e := range asList(identical["evidence"]) {
		ref := asMap(e)
		if ref["traceId"] != "an" && ref["traceId"] != "old" {
			t.Fatalf("state evidence trace id=%+v", ref)
		}
	}
}

// Evidence is capped on request and says how many entries existed.
func TestAnalyzeEvidenceCap(t *testing.T) {
	dir := makeTraces(t)
	out := runAnalyze(t, dir, "-kind", "gas", "-id", "an", "-top", "100", "-max-evidence", "2")
	if len(asList(out["evidence"])) != 2 {
		t.Fatalf("evidence=%d, want 2", len(asList(out["evidence"])))
	}
	if out["evidenceTruncated"] != true || out["evidenceTotal"].(float64) <= 2 {
		t.Fatalf("truncation fields=%+v", out)
	}
}

// Bad CLI input returns an error and never a partial JSON report.
func TestAnalyzeCommandValidation(t *testing.T) {
	dir := t.TempDir()
	cases := [][]string{
		{"-dir", dir},
		{"-dir", dir, "-kind", "gas"},
		{"-dir", dir, "-kind", "nope", "-id", "x"},
		{"-dir", dir, "-kind", "state", "-id", ""},
		{"-dir", dir, "-kind", "calls", "-a", "x"},
		{"-dir", dir, "-kind", "calls", "-a", "x", "-b", "x"},
		{"-dir", dir, "-kind", "statediff", "-a", "x"},
		{"-dir", dir, "-kind", "statediff", "-a", "x", "-b", "x"},
		{"-dir", dir, "-kind", "diagnosis"},
		{"-dir", dir, "-kind", "suggest-fix"},
	}
	for _, args := range cases {
		var buf bytes.Buffer
		if err := analyzeCommand(args, &buf); err == nil {
			t.Fatalf("args %v: expected an error", args)
		}
		if buf.Len() != 0 {
			t.Fatalf("args %v: wrote output on error: %s", args, buf.String())
		}
	}
}

// A trace id that does not exist yields an explicit note in every single-trace
// kind, not invented data.
func TestAnalyzeMissingTraceIsHonest(t *testing.T) {
	dir := t.TempDir()
	gas := runAnalyze(t, dir, "-kind", "gas", "-id", "ghost")
	if gas["opCount"].(float64) != 0 || len(asList(gas["byFunction"])) != 0 {
		t.Fatalf("missing trace gas=%+v", gas)
	}
	diag := runAnalyze(t, dir, "-kind", "diagnosis", "-id", "ghost")
	if diag["failed"] != false || diag["failureType"] != "none" {
		t.Fatalf("missing trace diagnosis=%+v", diag)
	}
	if len(asList(diag["notes"])) == 0 {
		t.Fatalf("missing trace diagnosis has no note: %+v", diag)
	}
	fix := runAnalyze(t, dir, "-kind", "suggest-fix", "-id", "ghost")
	if len(asList(fix["suggestions"])) != 0 {
		t.Fatalf("missing trace produced suggestions: %+v", fix)
	}
	security := runAnalyze(t, dir, "-kind", "security", "-id", "ghost")
	if len(asList(security["findings"])) != 0 {
		t.Fatalf("missing trace produced findings: %+v", security)
	}
	state := runAnalyze(t, dir, "-kind", "state", "-id", "ghost")
	if state["available"] != false {
		t.Fatalf("missing trace state=%+v", state)
	}
}
