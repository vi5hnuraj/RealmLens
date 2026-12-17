package analysis

import (
	"sort"

	"github.com/realmlens/gnolens/trace"
)

// StateChangeAt is one package-level value change with the call that owned it.
type StateChangeAt struct {
	Realm     string `json:"realm"`
	Name      string `json:"name"`
	Before    string `json:"before,omitempty"`
	After     string `json:"after,omitempty"`
	Kind      string `json:"kind"` // changed, added, removed
	Seq       int    `json:"seq"`
	Event     string `json:"event"` // enter or exit
	Function  string `json:"function,omitempty"`
	CallRealm string `json:"callRealm,omitempty"`
	// File and Line are the call event's source location as recorded in the
	// snapshot. They are omitted when the snapshot has none (for example the
	// baseline or an exit without a declaration location).
	File string `json:"file,omitempty"`
	Line uint64 `json:"line,omitempty"`
}

// StateGroup is the set of state changes that happened while one call was the
// innermost active frame.
type StateGroup struct {
	Seq      int             `json:"seq"`
	Event    string          `json:"event"`
	Function string          `json:"function,omitempty"`
	Realm    string          `json:"callRealm,omitempty"`
	Depth    int             `json:"depth"`
	Changes  []StateChangeAt `json:"changes"`
}

// StateGroups is the call-boundary grouping of one run.
type StateGroups struct {
	Groups        []StateGroup `json:"groups"`
	ChangeCount   int          `json:"changeCount"`
	SnapshotCount int          `json:"snapshotCount"`
	Truncated     bool         `json:"truncated,omitempty"`
	Note          string       `json:"note,omitempty"`
}

// GroupCallStates attributes each package-level state change to the call that
// was executing between two consecutive call-boundary snapshots.
//
// The snapshots are real store reads taken at function entries and exits. The
// interval from one snapshot to the next was executed by the innermost frame
// on the stack at that time, so each change is attributed once, to its own
// call. A nested call does not duplicate its changes into its caller. If the
// recording hit its snapshot cap, the report says so.
func GroupCallStates(doc trace.CallStatesFile) StateGroups {
	out := StateGroups{
		Groups:        []StateGroup{},
		SnapshotCount: len(doc.Snapshots),
		Truncated:     doc.Truncated,
		Note:          "changes are attributed to the innermost call active between two call-boundary store snapshots",
	}
	if len(doc.Snapshots) == 0 {
		return out
	}

	type frame struct {
		function string
		realm    string
		depth    int
	}
	stack := make([]frame, 0, 8)

	var prev map[string]map[string]string
	for i, snap := range doc.Snapshots {
		if i == 0 && snap.Kind == "baseline" {
			prev = snap.Packages
			continue
		}

		var owner frame
		switch snap.Kind {
		case "enter":
			if len(stack) > 0 {
				owner = stack[len(stack)-1]
			} else {
				owner = frame{function: snap.Function, realm: snap.Realm, depth: snap.Depth}
			}
		case "exit":
			if len(stack) > 0 {
				owner = stack[len(stack)-1]
			} else {
				owner = frame{function: snap.Function, realm: snap.Realm, depth: snap.Depth}
			}
		default:
			owner = frame{function: snap.Function, realm: snap.Realm, depth: snap.Depth}
		}

		if prev != nil {
			changes := diffPackages(prev, snap.Packages)
			if len(changes) > 0 {
				for ci := range changes {
					changes[ci].Seq = snap.Seq
					changes[ci].Event = snap.Kind
					changes[ci].Function = owner.function
					changes[ci].CallRealm = owner.realm
					changes[ci].File = snap.File
					changes[ci].Line = snap.Line
				}
				out.Groups = append(out.Groups, StateGroup{
					Seq:      snap.Seq,
					Event:    snap.Kind,
					Function: owner.function,
					Realm:    owner.realm,
					Depth:    owner.depth,
					Changes:  changes,
				})
				out.ChangeCount += len(changes)
			}
		}
		prev = snap.Packages

		switch snap.Kind {
		case "enter":
			snapDepth := snap.Depth
			if len(stack) > 0 && snapDepth <= stack[len(stack)-1].depth {
				snapDepth = stack[len(stack)-1].depth + 1
			}
			stack = append(stack, frame{function: snap.Function, realm: snap.Realm, depth: snapDepth})
		case "exit":
			for k := len(stack) - 1; k >= 0; k-- {
				if stack[k].function == snap.Function && stack[k].depth == snap.Depth {
					stack = append(stack[:k], stack[k+1:]...)
					break
				}
			}
		}
	}
	return out
}

// diffPackages lists every changed package value between two snapshots,
// grouped by package path and sorted by package and name.
func diffPackages(before, after map[string]map[string]string) []StateChangeAt {
	realms := make([]string, 0, len(before)+len(after))
	seen := map[string]bool{}
	for realm := range before {
		if !seen[realm] {
			seen[realm] = true
			realms = append(realms, realm)
		}
	}
	for realm := range after {
		if !seen[realm] {
			seen[realm] = true
			realms = append(realms, realm)
		}
	}
	sort.Strings(realms)

	out := make([]StateChangeAt, 0)
	for _, realm := range realms {
		b := before[realm]
		a := after[realm]
		names := make([]string, 0, len(a)+len(b))
		nameSeen := map[string]bool{}
		for name := range b {
			if !nameSeen[name] {
				nameSeen[name] = true
				names = append(names, name)
			}
		}
		for name := range a {
			if !nameSeen[name] {
				nameSeen[name] = true
				names = append(names, name)
			}
		}
		sort.Strings(names)
		for _, name := range names {
			oldVal, oldOK := b[name]
			newVal, newOK := a[name]
			switch {
			case !oldOK && newOK:
				out = append(out, StateChangeAt{Realm: realm, Name: name, After: newVal, Kind: "added"})
			case oldOK && !newOK:
				out = append(out, StateChangeAt{Realm: realm, Name: name, Before: oldVal, Kind: "removed"})
			case oldOK && newOK && oldVal != newVal:
				out = append(out, StateChangeAt{Realm: realm, Name: name, Before: oldVal, After: newVal, Kind: "changed"})
			}
		}
	}
	return out
}

// StateDelta is one difference between the state diffs of two runs.
type StateDelta struct {
	Realm   string `json:"realm"`
	Name    string `json:"name"`
	Kind    string `json:"kind"` // only-in-a, only-in-b, differs
	BeforeA string `json:"beforeA,omitempty"`
	AfterA  string `json:"afterA,omitempty"`
	BeforeB string `json:"beforeB,omitempty"`
	AfterB  string `json:"afterB,omitempty"`
}

// StateCompare is the state-diff comparison of two runs.
type StateCompare struct {
	Realms  []string     `json:"realms"`
	Deltas  []StateDelta `json:"deltas"`
	OnlyInA int          `json:"onlyInA"`
	OnlyInB int          `json:"onlyInB"`
	Differs int          `json:"differs"`
	Same    int          `json:"same"`
	Note    string       `json:"note,omitempty"`
}

// CompareStateDiffs compares the state changes of two runs per realm.
//
// A value that changed in both runs with the same before and after is counted
// as "same" and is not listed. A change in one run only, or with a different
// before or after value, is listed with both sides shown.
func CompareStateDiffs(a, b map[string]trace.StateDiff) StateCompare {
	out := StateCompare{Realms: []string{}, Deltas: []StateDelta{}}
	realmSeen := map[string]bool{}
	realms := make([]string, 0, len(a)+len(b))
	for realm := range a {
		if !realmSeen[realm] {
			realmSeen[realm] = true
			realms = append(realms, realm)
		}
	}
	for realm := range b {
		if !realmSeen[realm] {
			realmSeen[realm] = true
			realms = append(realms, realm)
		}
	}
	sort.Strings(realms)
	out.Realms = realms

	for _, realm := range realms {
		ma := changeMap(a[realm])
		mb := changeMap(b[realm])
		names := make([]string, 0, len(ma)+len(mb))
		nameSeen := map[string]bool{}
		for n := range ma {
			if !nameSeen[n] {
				nameSeen[n] = true
				names = append(names, n)
			}
		}
		for n := range mb {
			if !nameSeen[n] {
				nameSeen[n] = true
				names = append(names, n)
			}
		}
		sort.Strings(names)
		for _, name := range names {
			ca, inA := ma[name]
			cb, inB := mb[name]
			switch {
			case inA && !inB:
				out.OnlyInA++
				out.Deltas = append(out.Deltas, StateDelta{
					Realm: realm, Name: name, Kind: "only-in-a",
					BeforeA: ca.Before, AfterA: ca.After,
				})
			case !inA && inB:
				out.OnlyInB++
				out.Deltas = append(out.Deltas, StateDelta{
					Realm: realm, Name: name, Kind: "only-in-b",
					BeforeB: cb.Before, AfterB: cb.After,
				})
			case ca.Before != cb.Before || ca.After != cb.After:
				out.Differs++
				out.Deltas = append(out.Deltas, StateDelta{
					Realm: realm, Name: name, Kind: "differs",
					BeforeA: ca.Before, AfterA: ca.After,
					BeforeB: cb.Before, AfterB: cb.After,
				})
			default:
				out.Same++
			}
		}
	}
	out.Note = "state diffs only; nothing was re-run"
	return out
}

func changeMap(d trace.StateDiff) map[string]trace.StateChange {
	out := make(map[string]trace.StateChange, len(d.Changes))
	for _, c := range d.Changes {
		out[c.Name] = c
	}
	return out
}
