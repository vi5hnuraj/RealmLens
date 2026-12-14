// Package vm adapts VM hooks to the GnoVM.
//
// The GnoVM exposes one real hook that runs inside its execution loop:
//
//	gnovm/pkg/gnolang/machine.go:  if m.Debugger.enabled { m.Debug() }
//
// `Machine.Debug()` is called for every VM operation. `Debugger.Enable` is
// exported, so a tracer can take the place of the interactive debugger and
// drive it with `step`. At each pause the machine exposes real state:
// `m.Frames`, `m.LastBlock()`, `m.Stage`, `m.Lastline`, `m.Store`. Nothing is
// invented: every file, line and function in a trace comes from those.
package vm

import (
	"go/ast"
	"go/token"
	"sort"
	"strings"

	"github.com/gnolang/gno/gnovm/pkg/parser"
	"github.com/realmlens/gnolens/trace"
)

// SourceIndex maps source positions to functions.
//
// It parses `.gno` files and records the line span of every function
// declaration. It names frames the VM reports without a function value, and
// checks that a traced line exists in source.
type SourceIndex struct {
	files map[string]*sourceFile
}

type sourceFile struct {
	text  string
	lines int
	index *trace.SourceIndex
}

// BuildSourceIndex parses every file. Keys are file names as the VM reports
// them (usually a base name).
func BuildSourceIndex(files map[string]string) (*SourceIndex, error) {
	idx := &SourceIndex{files: make(map[string]*sourceFile, len(files))}

	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)

	for _, name := range names {
		src := files[name]
		ranges, err := functionRanges(name, src)
		if err != nil {
			return nil, err
		}
		idx.files[name] = &sourceFile{
			text:  src,
			lines: strings.Count(src, "\n") + 1,
			index: trace.NewSourceIndex(map[string][]trace.Interval{name: ranges}),
		}
	}
	return idx, nil
}

// functionRanges returns one interval per function declaration and closure.
func functionRanges(filename, src string) ([]trace.Interval, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filename, src, parser.Mode(0))
	if err != nil {
		return nil, err
	}

	var out []trace.Interval
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok {
			continue
		}
		begin := uint64(fset.Position(fn.Pos()).Line)
		end := uint64(fset.Position(fn.End()).Line) + 1
		if begin == 0 {
			continue
		}
		out = append(out, trace.Interval{
			Begin: begin,
			End:   end,
			Name:  fn.Name.Name,
			File:  filename,
			Depth: 0,
		})

		// Closures keep an empty name: Gno has no symbol for them.
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			lit, ok := n.(*ast.FuncLit)
			if !ok {
				return true
			}
			out = append(out, trace.Interval{
				Begin: uint64(fset.Position(lit.Pos()).Line),
				End:   uint64(fset.Position(lit.End()).Line) + 1,
				Name:  "",
				File:  filename,
				Depth: 1,
			})
			return true
		})
	}
	return out, nil
}

// NameOf returns the enclosing function name for a line.
func (s *SourceIndex) NameOf(file string, line uint64) string {
	sf := s.lookup(file)
	if sf == nil {
		return ""
	}
	name, _ := sf.index.FunctionAt(baseOf(file), line)
	return name
}

// HasLine reports whether the trace location exists in the parsed source.
func (s *SourceIndex) HasLine(file string, line uint64) bool {
	sf := s.lookup(file)
	if sf == nil || line == 0 {
		return false
	}
	return line <= uint64(sf.lines)
}

// File returns the source text for the debugger's listing, if known.
func (s *SourceIndex) File(pkgPath, file string) string {
	if sf := s.lookup(file); sf != nil {
		return sf.text
	}
	return ""
}

// Files returns the parsed file names.
func (s *SourceIndex) Files() []string {
	names := make([]string, 0, len(s.files))
	for n := range s.files {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

func (s *SourceIndex) lookup(file string) *sourceFile {
	if s == nil {
		return nil
	}
	if sf := s.files[file]; sf != nil {
		return sf
	}
	return s.files[baseOf(file)]
}

func baseOf(p string) string {
	if i := strings.LastIndexAny(p, "/\\"); i >= 0 {
		return p[i+1:]
	}
	return p
}
