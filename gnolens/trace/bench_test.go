package trace

import (
	"path/filepath"
	"testing"
)

func benchmarkNodes(n int) []InstructionTrace {
	out := make([]InstructionTrace, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, InstructionTrace{
			Instruction: 0,
			Trace: []TraceStep{
				Step("main.gno", uint64(i%40+1), true, "call"),
				LineStep("main.gno", uint64(i%40+1)),
			},
		})
	}
	return out
}

func BenchmarkBuildTraceTree(b *testing.B) {
	in := benchmarkNodes(5000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if got := BuildTraceTree(in); len(got) == 0 {
			b.Fatal("empty tree")
		}
	}
}

func BenchmarkSaveTrace(b *testing.B) {
	nodes := BuildTraceTree(benchmarkNodes(5000))
	path := filepath.Join(b.TempDir(), "trace.json")
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := SaveTrace(nodes, path); err != nil {
			b.Fatal(err)
		}
	}
}
