package vm

import (
	"io"
	"path/filepath"
	"testing"
)

// BenchmarkRunSourceSteps measures a normal source-level trace.
func BenchmarkRunSourceSteps(b *testing.B) {
	for i := 0; i < b.N; i++ {
		_, err := Run(Options{
			PkgDir:   filepath.Join("..", "testdata", "state"),
			PkgPath:  "gno.land/r/demo/state",
			TxID:     "bench",
			OutDir:   b.TempDir(),
			MaxSteps: 50_000,
			Stdout:   io.Discard,
		})
		if err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkRunOperationSteps measures the per-operation record, the slower mode.
func BenchmarkRunOperationSteps(b *testing.B) {
	for i := 0; i < b.N; i++ {
		_, err := Run(Options{
			PkgDir:   filepath.Join("..", "testdata", "state"),
			PkgPath:  "gno.land/r/demo/state",
			TxID:     "bench",
			OutDir:   b.TempDir(),
			Ops:      true,
			MaxSteps: 50_000,
			Stdout:   io.Discard,
		})
		if err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkBigLoopSource measures a larger run with the source tree only.
func BenchmarkBigLoopSource(b *testing.B) {
	for i := 0; i < b.N; i++ {
		_, err := Run(Options{
			PkgDir:   filepath.Join("..", "testdata", "bigloop"),
			PkgPath:  "gno.land/r/demo/bigloop",
			TxID:     "bench",
			OutDir:   b.TempDir(),
			MaxSteps: 200_000,
			Stdout:   io.Discard,
		})
		if err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkBigLoopOps measures the same run with the operation record.
func BenchmarkBigLoopOps(b *testing.B) {
	for i := 0; i < b.N; i++ {
		_, err := Run(Options{
			PkgDir:   filepath.Join("..", "testdata", "bigloop"),
			PkgPath:  "gno.land/r/demo/bigloop",
			TxID:     "bench",
			OutDir:   b.TempDir(),
			Ops:      true,
			MaxSteps: 200_000,
			Stdout:   io.Discard,
		})
		if err != nil {
			b.Fatal(err)
		}
	}
}
