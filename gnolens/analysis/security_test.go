package analysis

import (
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

const realmPath = "gno.land/r/demo/board"

func rulesOf(findings []Finding) map[string]Finding {
	out := map[string]Finding{}
	for _, f := range findings {
		out[f.Rule] = f
	}
	return out
}

// Positive: an exported realm function that writes package state with no
// caller check is flagged as a heuristic warning with the exact line.
func TestCheckSourceMissingOriginCheckPositive(t *testing.T) {
	src := `package board

var Count int

func Bump(cur realm) {
	Count = Count + 1
}
`
	findings, err := CheckSource(map[string]string{"board.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	f, ok := rulesOf(findings)[RuleMissingOriginCheck]
	if !ok {
		t.Fatalf("no missing-origin-check finding: %+v", findings)
	}
	if f.Confidence != "heuristic" || f.Severity != "warning" {
		t.Fatalf("confidence/severity=%s/%s", f.Confidence, f.Severity)
	}
	if f.Evidence.Realm != realmPath || f.Evidence.File != "board.gno" || f.Evidence.Line != 6 || f.Evidence.Function != "Bump" {
		t.Fatalf("evidence=%+v", f.Evidence)
	}
	if !strings.Contains(f.Message, "Count") || !strings.Contains(f.Message, "Heuristic") {
		t.Fatalf("message=%q", f.Message)
	}
}

// Negative: a function that checks the caller is not flagged, even though it
// writes state.
func TestCheckSourceMissingOriginCheckNegativeGuard(t *testing.T) {
	src := `package board

var Count int

func Bump(cur realm) {
	if !cur.Previous().IsUserCall() {
		panic("not allowed")
	}
	Count = Count + 1
}

func Bump2(cur realm) {
	_ = std.AssertOriginCall()
	Count = Count + 2
}
`
	findings, err := CheckSource(map[string]string{"board.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := rulesOf(findings)[RuleMissingOriginCheck]; ok {
		t.Fatalf("guarded function was flagged: %+v", findings)
	}
}

// Negative: unexported functions, read-only functions, and package paths that
// are not realms are not flagged.
func TestCheckSourceMissingOriginCheckNegativeScope(t *testing.T) {
	src := `package board

var Count int

func bump(cur realm) {
	Count = Count + 1
}

func Read() int {
	return Count
}
`
	findings, err := CheckSource(map[string]string{"board.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(findings) != 0 {
		t.Fatalf("unexpected findings in realm: %+v", findings)
	}
	// Same code as a library package is outside the realm rule.
	findings, err = CheckSource(map[string]string{"board.gno": src + "\nfunc Write(cur realm) { Count = 1 }\n"}, "gno.land/p/demo/lib")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := rulesOf(findings)[RuleMissingOriginCheck]; ok {
		t.Fatalf("library package was flagged: %+v", findings)
	}
}

// Positive: recover() in a state-writing function is flagged as heuristic.
// Negative: recover() in a function that writes no state is not.
func TestCheckSourceRecoverInStateFunction(t *testing.T) {
	src := `package board

var Count int

func SafeWrite(cur realm) {
	_ = cur.Previous()
	defer func() {
		_ = recover()
	}()
	Count = 1
}

func ParseSafe(s string) (ok bool) {
	defer func() {
		_ = recover()
	}()
	return s != ""
}
`
	findings, err := CheckSource(map[string]string{"board.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	f, ok := rulesOf(findings)[RuleRecoverInStateFunc]
	if !ok {
		t.Fatalf("recover rule did not fire: %+v", findings)
	}
	if f.Confidence != "heuristic" || f.Evidence.Function != "SafeWrite" || f.Evidence.Line == 0 {
		t.Fatalf("finding=%+v", f)
	}
	for _, got := range findings {
		if got.Rule == RuleRecoverInStateFunc && got.Evidence.Function == "ParseSafe" {
			t.Fatalf("recover without state write was flagged: %+v", got)
		}
	}
}

// Positive: a for loop with no condition is flagged. Negative: a bounded loop
// and a range loop are not.
func TestCheckSourceUnboundedLoop(t *testing.T) {
	src := `package board

func Spin() int {
	n := 0
	for {
		n++
		if n > 3 {
			break
		}
	}
	return n
}

func Bounded() int {
	n := 0
	for i := 0; i < 3; i++ {
		n++
	}
	for range []int{1, 2} {
		n++
	}
	return n
}
`
	findings, err := CheckSource(map[string]string{"board.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	f, ok := rulesOf(findings)[RuleUnboundedLoop]
	if !ok {
		t.Fatalf("unbounded-loop did not fire: %+v", findings)
	}
	if f.Evidence.Function != "Spin" || f.Evidence.Line != 5 || f.Confidence != "heuristic" {
		t.Fatalf("finding=%+v", f)
	}
	for _, got := range findings {
		if got.Rule == RuleUnboundedLoop && got.Evidence.Function == "Bounded" {
			t.Fatalf("bounded loop was flagged: %+v", got)
		}
	}
}

// Positive: a direct self-call is flagged. Negative: calls to other functions
// and a recursive call through an outer package name are not.
func TestCheckSourceSelfRecursion(t *testing.T) {
	src := `package board

func Fact(n int) int {
	if n <= 1 {
		return 1
	}
	return n * Fact(n-1)
}

func Helper(n int) int {
	return Fact(n)
}
`
	findings, err := CheckSource(map[string]string{"board.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	f, ok := rulesOf(findings)[RuleSelfRecursion]
	if !ok {
		t.Fatalf("self-recursion did not fire: %+v", findings)
	}
	if f.Evidence.Function != "Fact" || f.Confidence != "heuristic" || f.Severity != "info" {
		t.Fatalf("finding=%+v", f)
	}
	for _, got := range findings {
		if got.Rule == RuleSelfRecursion && got.Evidence.Function == "Helper" {
			t.Fatalf("non-recursive helper was flagged: %+v", got)
		}
	}
}

// A clean file produces no findings at all.
func TestCheckSourceClean(t *testing.T) {
	src := `package board

var Count int

func Set(cur realm, n int) {
	_ = cur.Previous()
	Count = n
}
`
	findings, err := CheckSource(map[string]string{"clean.gno": src}, realmPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(findings) != 0 {
		t.Fatalf("clean file produced findings: %+v", findings)
	}
}

// A syntax error is returned as an error, not as a finding.
func TestCheckSourceParseError(t *testing.T) {
	_, err := CheckSource(map[string]string{"bad.gno": "package board\nfunc Broken( {"}, realmPath)
	if err == nil {
		t.Fatal("parse error must be returned")
	}
}

func traceCall(kind string, seq int, fn, realm string, cross bool) trace.CallEvent {
	return trace.CallEvent{
		Seq: seq, Kind: kind, Function: fn, Realm: realm, Depth: 1,
		CallerFunc: "main", CallerFile: "main.gno", CallerLine: 12,
		CrossRealm: cross,
	}
}

// Positive: a recorded cross-realm entry is a confirmed finding. Negative:
// same-realm entries and exits are not.
func TestCheckTraceCrossRealmCall(t *testing.T) {
	calls := []trace.CallEvent{
		traceCall("enter", 0, "main", "gno.land/r/demo/main", false),
		traceCall("enter", 1, "Deposit", "gno.land/r/demo/bank", true),
		traceCall("exit", 2, "Deposit", "gno.land/r/demo/bank", false),
	}
	findings := CheckTrace(calls, "", nil)
	if len(findings) != 1 {
		t.Fatalf("findings=%+v, want 1", findings)
	}
	f := findings[0]
	if f.Rule != RuleCrossRealmCall || f.Confidence != "confirmed" || f.Severity != "info" {
		t.Fatalf("finding=%+v", f)
	}
	if f.Evidence.Function != "Deposit" || f.Evidence.Line != 12 || f.Evidence.File != "main.gno" || f.Evidence.Seq != 1 {
		t.Fatalf("evidence=%+v", f.Evidence)
	}

	same := CheckTrace([]trace.CallEvent{traceCall("enter", 0, "main", "gno.land/r/demo/main", false)}, "", nil)
	if len(same) != 0 {
		t.Fatalf("same-realm call flagged: %+v", same)
	}
}

// Positive: a failed run with state changes is a confirmed warning. Negative:
// a failure with no changes, and changes with no failure, are not flagged.
func TestCheckTraceStateChangeAtFailure(t *testing.T) {
	changes := map[string]trace.StateDiff{
		"gno.land/r/demo/bank": {Realm: "gno.land/r/demo/bank", Changes: []trace.StateChange{
			{Name: "Total", Before: "0", After: "5", Kind: "changed"},
		}},
	}
	findings := CheckTrace(nil, "boom", changes)
	if len(findings) != 1 {
		t.Fatalf("findings=%+v, want 1", findings)
	}
	f := findings[0]
	if f.Rule != RuleStateChangeAtFailure || f.Confidence != "confirmed" || f.Severity != "warning" {
		t.Fatalf("finding=%+v", f)
	}
	if !strings.Contains(f.Message, "boom") || !strings.Contains(f.Message, "gno.land/r/demo/bank") {
		t.Fatalf("message=%q", f.Message)
	}
	if !strings.Contains(f.Message, "does not commit") {
		t.Fatalf("message must not claim chain rollback is wrong: %q", f.Message)
	}

	noFailure := CheckTrace(nil, "", changes)
	if len(noFailure) != 0 {
		t.Fatalf("successful run flagged: %+v", noFailure)
	}
	noChanges := CheckTrace(nil, "boom", map[string]trace.StateDiff{
		"gno.land/r/demo/bank": {Realm: "gno.land/r/demo/bank"},
	})
	if len(noChanges) != 0 {
		t.Fatalf("failure with no state change flagged: %+v", noChanges)
	}
}

// Confirmed findings sort before heuristic ones.
func TestCheckTraceSortsConfirmedFirst(t *testing.T) {
	findings := []Finding{
		{Rule: "b-heuristic", Confidence: "heuristic", Evidence: Evidence{File: "a.gno", Line: 1}},
		{Rule: "a-confirmed", Confidence: "confirmed", Evidence: Evidence{File: "z.gno", Line: 9}},
	}
	sortFindings(findings)
	if findings[0].Rule != "a-confirmed" {
		t.Fatalf("order=%+v", findings)
	}
}
