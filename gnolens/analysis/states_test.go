package analysis

import (
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func snap(seq int, kind, fn, realm string, depth int, pkgs map[string]map[string]string) trace.CallStateSnapshot {
	return trace.CallStateSnapshot{
		Seq: seq, Kind: kind, Function: fn, Realm: realm, Depth: depth, Packages: pkgs,
	}
}

func pkgs(pairs ...any) map[string]map[string]string {
	out := map[string]map[string]string{}
	for i := 0; i+2 < len(pairs); i += 3 {
		realm := pairs[i].(string)
		name := pairs[i+1].(string)
		value := pairs[i+2].(string)
		if out[realm] == nil {
			out[realm] = map[string]string{}
		}
		out[realm][name] = value
	}
	return out
}

// Each change is attributed once, to the innermost call active between the two
// snapshots. A nested call's change does not appear in its caller's group.
func TestGroupCallStatesExclusiveAttribution(t *testing.T) {
	base := pkgs("r/a", "X", "0", "r/b", "N", "0")
	afterDeposit := pkgs("r/a", "X", "0", "r/b", "N", "5")
	afterMain := pkgs("r/a", "X", "1", "r/b", "N", "5")
	doc := trace.CallStatesFile{Snapshots: []trace.CallStateSnapshot{
		snap(-1, "baseline", "", "", 0, base),
		snap(0, "enter", "main", "r/a", 0, base),
		snap(1, "enter", "Deposit", "r/b", 1, base),
		snap(2, "exit", "Deposit", "r/b", 1, afterDeposit),
		snap(3, "exit", "main", "r/a", 0, afterMain),
	}}

	groups := GroupCallStates(doc)
	if len(groups.Groups) != 2 || groups.ChangeCount != 2 {
		t.Fatalf("groups=%+v", groups.Groups)
	}
	g0 := groups.Groups[0]
	if g0.Function != "Deposit" || g0.Realm != "r/b" || g0.Seq != 2 || g0.Event != "exit" {
		t.Fatalf("first group=%+v, want Deposit r/b at seq 2", g0)
	}
	if len(g0.Changes) != 1 || g0.Changes[0].Realm != "r/b" || g0.Changes[0].Name != "N" ||
		g0.Changes[0].Before != "0" || g0.Changes[0].After != "5" || g0.Changes[0].Kind != "changed" {
		t.Fatalf("first group changes=%+v", g0.Changes)
	}
	g1 := groups.Groups[1]
	if g1.Function != "main" || g1.Realm != "r/a" || g1.Seq != 3 {
		t.Fatalf("second group=%+v, want main r/a at seq 3", g1)
	}
	if len(g1.Changes) != 1 || g1.Changes[0].Name != "X" || g1.Changes[0].After != "1" {
		t.Fatalf("second group changes=%+v", g1.Changes)
	}
	for _, ch := range g1.Changes {
		if ch.Realm == "r/b" {
			t.Fatal("nested call change leaked into the caller group")
		}
	}
}

// Added and removed values are reported with their kind.
func TestGroupCallStatesAddedAndRemoved(t *testing.T) {
	base := pkgs("r/a", "Keep", "1", "r/a", "Gone", "2")
	after := pkgs("r/a", "Keep", "1", "r/a", "New", "3")
	doc := trace.CallStatesFile{Snapshots: []trace.CallStateSnapshot{
		snap(-1, "baseline", "", "", 0, base),
		snap(0, "enter", "main", "r/a", 0, base),
		snap(1, "exit", "main", "r/a", 0, after),
	}}
	groups := GroupCallStates(doc)
	if len(groups.Groups) != 1 {
		t.Fatalf("groups=%+v", groups.Groups)
	}
	kinds := map[string]string{}
	for _, ch := range groups.Groups[0].Changes {
		kinds[ch.Name] = ch.Kind
	}
	if kinds["New"] != "added" || kinds["Gone"] != "removed" {
		t.Fatalf("kinds=%+v", kinds)
	}
	if _, ok := kinds["Keep"]; ok {
		t.Fatal("unchanged value was listed")
	}
}

// Cross-realm changes are grouped by the realm that owns the changed value.
func TestGroupCallStatesCrossRealmOwnership(t *testing.T) {
	base := pkgs("r/a", "X", "0", "r/b", "Y", "0")
	both := pkgs("r/a", "X", "1", "r/b", "Y", "2")
	doc := trace.CallStatesFile{Snapshots: []trace.CallStateSnapshot{
		snap(-1, "baseline", "", "", 0, base),
		snap(0, "enter", "main", "r/a", 0, base),
		snap(1, "exit", "main", "r/a", 0, both),
	}}
	groups := GroupCallStates(doc)
	if groups.ChangeCount != 2 {
		t.Fatalf("change count=%d, want 2", groups.ChangeCount)
	}
	realms := map[string]bool{}
	for _, ch := range groups.Groups[0].Changes {
		realms[ch.Realm] = true
		if ch.CallRealm != "r/a" || ch.Function != "main" {
			t.Fatalf("owner not recorded: %+v", ch)
		}
	}
	if !realms["r/a"] || !realms["r/b"] {
		t.Fatalf("expected a change owned by each realm: %+v", realms)
	}
}

// A run with no changes has no groups, and a truncated recording says so.
func TestGroupCallStatesEmptyAndTruncated(t *testing.T) {
	base := pkgs("r/a", "X", "1")
	doc := trace.CallStatesFile{Truncated: true, Snapshots: []trace.CallStateSnapshot{
		snap(-1, "baseline", "", "", 0, base),
		snap(0, "enter", "main", "r/a", 0, base),
		snap(1, "exit", "main", "r/a", 0, base),
	}}
	groups := GroupCallStates(doc)
	if len(groups.Groups) != 0 || groups.ChangeCount != 0 {
		t.Fatalf("no-change run produced groups: %+v", groups)
	}
	if !groups.Truncated {
		t.Fatal("truncated flag was not carried through")
	}
	if empty := GroupCallStates(trace.CallStatesFile{}); len(empty.Groups) != 0 || empty.SnapshotCount != 0 {
		t.Fatalf("empty doc: %+v", empty)
	}
}

func TestCompareStateDiffsKinds(t *testing.T) {
	a := map[string]trace.StateDiff{
		"r/a": {Realm: "r/a", Changes: []trace.StateChange{
			{Name: "Same", Before: "1", After: "2", Kind: "changed"},
			{Name: "OnlyA", After: "1", Kind: "added"},
			{Name: "Diff", Before: "1", After: "2", Kind: "changed"},
		}},
		"r/old": {Realm: "r/old", Changes: []trace.StateChange{{Name: "Gone", Before: "x", Kind: "removed"}}},
	}
	b := map[string]trace.StateDiff{
		"r/a": {Realm: "r/a", Changes: []trace.StateChange{
			{Name: "Same", Before: "1", After: "2", Kind: "changed"},
			{Name: "OnlyB", After: "9", Kind: "added"},
			{Name: "Diff", Before: "1", After: "3", Kind: "changed"},
		}},
		"r/new": {Realm: "r/new", Changes: []trace.StateChange{{Name: "Fresh", After: "y", Kind: "added"}}},
	}
	r := CompareStateDiffs(a, b)
	if r.Same != 1 || r.OnlyInA != 2 || r.OnlyInB != 2 || r.Differs != 1 {
		t.Fatalf("summary=%+v", r)
	}
	if len(r.Deltas) != 5 {
		t.Fatalf("deltas=%+v", r.Deltas)
	}
	byKey := map[string]StateDelta{}
	for _, d := range r.Deltas {
		byKey[d.Realm+"."+d.Name] = d
	}
	d := byKey["r/a.Diff"]
	if d.Kind != "differs" || d.AfterA != "2" || d.AfterB != "3" || d.BeforeA != "1" || d.BeforeB != "1" {
		t.Fatalf("differs delta=%+v", d)
	}
	if got := byKey["r/a.OnlyA"]; got.Kind != "only-in-a" || got.AfterA != "1" || got.AfterB != "" {
		t.Fatalf("only-in-a delta=%+v", got)
	}
	if got := byKey["r/a.OnlyB"]; got.Kind != "only-in-b" || got.AfterB != "9" {
		t.Fatalf("only-in-b delta=%+v", got)
	}
	if got := byKey["r/old.Gone"]; got.Kind != "only-in-a" || got.BeforeA != "x" {
		t.Fatalf("removed realm delta=%+v", got)
	}
	if _, ok := byKey["r/a.Same"]; ok {
		t.Fatal("equal change must not be listed")
	}
}

func TestCompareStateDiffsEmpty(t *testing.T) {
	r := CompareStateDiffs(nil, nil)
	if len(r.Deltas) != 0 || r.Same != 0 || len(r.Realms) != 0 {
		t.Fatalf("empty compare: %+v", r)
	}
	if r.Note == "" {
		t.Fatal("note should say the result comes from state diffs only")
	}
}
