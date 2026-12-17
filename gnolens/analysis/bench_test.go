package analysis

import (
	"fmt"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

func benchOps(n int) []trace.OpStep {
	steps := make([]trace.OpStep, n)
	realms := []string{"gno.land/r/demo/a", "gno.land/r/demo/b", "gno.land/r/demo/c"}
	fns := []string{"main", "bump", "Deposit", "Render"}
	var gas int64
	for i := range steps {
		gas += int64(i%17 + 1)
		steps[i] = trace.OpStep{
			Op: "OpAdd", File: "main.gno", Line: uint64(i%200 + 1),
			Function: fns[i%len(fns)], Realm: realms[i%len(realms)],
			Stack: 1, Gas: gas,
		}
	}
	return steps
}

func BenchmarkAnalyzeGas100k(b *testing.B) {
	steps := benchOps(100_000)
	opts := GasOptions{Metered: true, TotalGas: steps[len(steps)-1].Gas + 10, TopN: 20}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if r := AnalyzeGas(steps, opts); r.TotalGas == 0 {
			b.Fatal("empty report")
		}
	}
}

func BenchmarkCompareCalls10k(b *testing.B) {
	events := make([]trace.CallEvent, 10_000)
	for i := range events {
		events[i] = trace.CallEvent{
			Seq: i, Kind: "enter", Function: fmt.Sprintf("f%d", i%50),
			Realm: "gno.land/r/demo/a", Depth: 1 + i%4, CallerFunc: "main",
		}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if r := CompareCalls(events, events); r.Same != 10_000 {
			b.Fatal("bad compare")
		}
	}
}

func BenchmarkGroupCallStates5k(b *testing.B) {
	pkgs := func(v string) map[string]map[string]string {
		return map[string]map[string]string{
			"gno.land/r/demo/a": {"X": v, "Y": "1"},
			"gno.land/r/demo/b": {"N": v},
		}
	}
	snaps := make([]trace.CallStateSnapshot, 0, 5001)
	snaps = append(snaps, trace.CallStateSnapshot{Seq: -1, Kind: "baseline", Packages: pkgs("0")})
	for i := 0; i < 5000; i++ {
		kind := "enter"
		if i%2 == 1 {
			kind = "exit"
		}
		snaps = append(snaps, trace.CallStateSnapshot{
			Seq: i, Kind: kind, Depth: i % 5, Function: "f", Realm: "gno.land/r/demo/a",
			Packages: pkgs(fmt.Sprint(i)),
		})
	}
	doc := trace.CallStatesFile{Snapshots: snaps}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if r := GroupCallStates(doc); r.ChangeCount == 0 {
			b.Fatal("no changes")
		}
	}
}

func BenchmarkCompareStateDiffs(b *testing.B) {
	mk := func(off int) map[string]trace.StateDiff {
		out := map[string]trace.StateDiff{}
		for r := 0; r < 5; r++ {
			realm := fmt.Sprintf("gno.land/r/demo/r%d", r)
			d := trace.StateDiff{Realm: realm}
			for i := 0; i < 100; i++ {
				d.Changes = append(d.Changes, trace.StateChange{
					Name: fmt.Sprintf("V%d", i), Before: "0", After: fmt.Sprint(i + off), Kind: "changed",
				})
			}
			out[realm] = d
		}
		return out
	}
	a, bb := mk(0), mk(1)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if r := CompareStateDiffs(a, bb); r.Differs != 500 {
			b.Fatal("bad compare")
		}
	}
}

func BenchmarkCheckSource(b *testing.B) {
	src := `package board

var Count int

func Bump(cur realm) {
	_ = cur.Previous()
	Count = Count + 1
}
`
	files := map[string]string{"board.gno": src}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := CheckSource(files, realmPath); err != nil {
			b.Fatal(err)
		}
	}
}
