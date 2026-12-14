// Command gnolens executes a Gno package with the RealmLens tracer installed
// and writes trace files under <pkg>/realmlens-traces/.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/realmlens/gnolens/vm"
)

func main() {
	pkgDir := flag.String("pkg", ".", "Gno package directory")
	pkgPath := flag.String("pkgpath", "", "Gno package path (default: gno.land/r/demo/<dir>)")
	txID := flag.String("tx", "local", "trace id used in file names (default: local)")
	outDir := flag.String("out", "", "output directory (default: <pkg>/realmlens-traces)")
	instruction := flag.Int("instruction", 0, "message index (0-255)")
	locals := flag.Bool("locals", true, "record the current frame's local variables")
	maxSteps := flag.Int("max-steps", 100000, "step budget")
	var deps depList
	flag.Var(&deps, "dep", "dependency as pkgpath=dir (repeatable)")
	flag.Parse()

	path := *pkgPath
	if path == "" {
		abs, err := filepath.Abs(*pkgDir)
		if err != nil {
			fail(err)
		}
		base := filepath.Base(abs)
		if base == "." || base == string(filepath.Separator) {
			fail(fmt.Errorf("cannot derive a package path from %q; pass -pkgpath", *pkgDir))
		}
		path = "gno.land/r/demo/" + strings.ReplaceAll(base, "-", "_")
	}
	if *instruction < 0 || *instruction > 255 {
		fail(fmt.Errorf("-instruction must be in 0..255"))
	}

	res, err := vm.Run(vm.Options{
		PkgDir:      *pkgDir,
		PkgPath:     path,
		TxID:        *txID,
		OutDir:      *outDir,
		Instruction: uint8(*instruction),
		Locals:      *locals,
		MaxSteps:    *maxSteps,
		Stdout:      os.Stdout,
		Deps:        deps,
	})
	if res != nil {
		report := map[string]any{
			"package":   path,
			"traceId":   *txID,
			"files":     res.Files,
			"steps":     res.Steps,
			"sections":  res.Sections,
			"panic":     res.Err,
			"exitError": nil,
		}
		if err != nil {
			report["exitError"] = err.Error()
		}
		body, _ := json.MarshalIndent(report, "", "  ")
		fmt.Println(string(body))
		os.Exit(0)
	}
	fail(err)
}

// depList collects repeated -dep pkgpath=dir flags.
type depList []vm.Dependency

func (d *depList) String() string { return "" }

func (d *depList) Set(value string) error {
	idx := strings.Index(value, "=")
	if idx <= 0 || idx == len(value)-1 {
		return fmt.Errorf("expected pkgpath=dir, got %q", value)
	}
	*d = append(*d, vm.Dependency{PkgPath: value[:idx], Dir: value[idx+1:]})
	return nil
}

func fail(err error) {
	if err == nil {
		err = fmt.Errorf("unknown failure")
	}
	fmt.Fprintln(os.Stderr, "gnolens:", err)
	os.Exit(1)
}
