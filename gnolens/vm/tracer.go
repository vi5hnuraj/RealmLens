package vm

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	gno "github.com/gnolang/gno/gnovm/pkg/gnolang"
	"github.com/realmlens/gnolens/trace"
)

// Options holds the inputs of a tracing run: a package directory, a package
// path, a trace id, an instruction index and an output directory.
type Options struct {
	// PkgDir is the Gno package directory.
	PkgDir string
	// PkgPath is the Gno package path, e.g. gno.land/r/demo/execpanic.
	PkgPath string
	// TxID names the trace files. A local run has no chain hash, so the CLI
	// requires an explicit id.
	TxID string
	// OutDir is where trace files are written.
	OutDir string
	// Instruction is the message index.
	Instruction uint8
	// Locals enables reading the current frame's block variables.
	Locals bool
	// MaxSteps bounds the trace. When reached, stepping switches to continue.
	MaxSteps int
	// Ops records every VM operation, not only the source-line changes. It
	// uses the debugger's per-operation step mode, so it is slower and the
	// record is bounded by MaxSteps.
	Ops bool
	// Stdout receives VM output. Logs are still captured for the trace.
	Stdout io.Writer
	// Deps are packages imported by the traced package. They must be loaded
	// before the traced package runs, as a deployed program would be.
	Deps []Dependency
}

// Result reports what a run produced.
type Result struct {
	Files    []string
	Err      string
	Steps    int
	Sections int
}

type frameInfo struct {
	Name     string
	PkgPath  string
	DeclFile string
	DeclLine uint64
	CallFile string
	CallLine uint64
	IsNative bool
}

type section struct {
	pkg         string
	depth       int
	instruction uint64
	traces      []trace.InstructionTrace
	ops         []trace.OpStep
	logs        []trace.LineLog
	state       map[string]any
}

// Tracer records the real machine state at every operation.
//
// Its state is: the current section, the message index, recorded steps, logs,
// the failing-frame dump and the source index. A section is one package run;
// Gno reports a package on every frame.
type Tracer struct {
	opts Options
	m    *gno.Machine
	idx  *SourceIndex

	mu       sync.Mutex
	finished bool
	steps    int

	sections []*section
	current  *section

	lastKey       string
	lastFile      string
	lastLine      uint64
	lastInstr     uint64
	errText       string
	stepBudgetHit bool
	stateDiffs    []trace.StateDiff
	// inObserve guards against re-entry. Printing a value can run Gno code
	// (Eval), and that code calls Machine.Debug, which calls back here.
	inObserve bool
}

func newTracer(m *gno.Machine, idx *SourceIndex, opts Options) *Tracer {
	if opts.Instruction == 0 {
		opts.Instruction = 0
	}
	if opts.MaxSteps <= 0 {
		opts.MaxSteps = 100_000
	}
	return &Tracer{m: m, idx: idx, opts: opts}
}

// Read makes the tracer the debugger's command source. It always asks for a
// single source-level step, which is exactly what `gno run -debug` does when a
// user types `s`. When the step budget is spent it asks to continue.
func (t *Tracer) Read(p []byte) (int, error) {
	cmd := "s\n"
	if t.opts.Ops && !t.budgetHit() {
		// "si" makes the debugger pause on every operation, not only on a
		// new source line.
		cmd = "si\n"
	}
	if t.budgetHit() {
		cmd = "c\n"
	}
	return copy(p, cmd), nil
}

func (t *Tracer) budgetHit() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.stepBudgetHit
}

// Write makes the tracer the debugger's output sink. The VM writes at every
// pause; each write is one opportunity to snapshot machine state.
func (t *Tracer) Write(p []byte) (int, error) {
	t.observe()
	return len(p), nil
}

// observe records the machine state at the current pause.
// Gno exposes frames, blocks and the current source location.
func (t *Tracer) observe() {
	defer func() { _ = recover() }() // a debugger pause must never kill the run

	t.mu.Lock()
	defer t.mu.Unlock()

	if t.finished || t.m == nil {
		return
	}
	if t.inObserve {
		return
	}
	t.inObserve = true
	defer func() { t.inObserve = false }()

	if t.steps >= t.opts.MaxSteps {
		t.stepBudgetHit = true
		return
	}

	// Static evaluation (StagePre) is type checking, not program execution.
	if t.m.Stage != gno.StageRun {
		return
	}

	loc, line := t.location()
	if t.opts.Ops {
		// The operation record and the source tree are both real; keep the
		// tree so the two views agree with each other.
		t.recordOp(loc, line)
	}
	if line == 0 {
		return
	}
	frames := t.frames()
	if len(frames) == 0 {
		return
	}

	// A section is one top-level invocation, so it is keyed by the outermost
	// traced package (main's package), not the innermost frame. A call into
	// another package or realm stays inside the same section and is drawn as
	// a nested node, which is what a call actually is.
	topPkg := frames[0].PkgPath
	key := fmt.Sprintf("%s|%s|%d|%d", topPkg, loc.File, line, len(frames))
	if key == t.lastKey {
		return
	}
	t.lastKey = key
	t.steps++

	sec := t.ensureSection(topPkg)

	traces := t.stepsFor(frames, loc.File, line)
	sec.traces = append(sec.traces, trace.InstructionTrace{
		Instruction: sec.instruction,
		Trace:       traces,
	})

	if t.opts.Locals {
		for name, value := range t.locals() {
			sec.state[name] = value
		}
	}

	t.lastFile = loc.File
	t.lastLine = line
	t.lastInstr = sec.instruction
}

// recordOp appends one operation step. It reads the opcode the VM is about to
// run, the value-stack depth and the gas meter, all from the live machine.
func (t *Tracer) recordOp(loc gno.Location, line uint64) {
	if line == 0 || len(t.m.Ops) == 0 {
		return
	}
	op := t.m.Ops[len(t.m.Ops)-1]

	funcName := ""
	if blk := t.m.LastBlock(); blk != nil && blk.Source != nil {
		if b, ok := blk.Source.(gno.BlockNode); ok {
			funcName = b.GetLocation().PkgPath
		}
	}
	if len(t.m.Frames) > 0 {
		if fn := t.m.Frames[len(t.m.Frames)-1].Func; fn != nil {
			funcName = string(fn.Name)
		}
	}

	var gas int64
	if t.m.GasMeter != nil {
		gas = int64(t.m.GasMeter.GasConsumed())
	}

	sec := t.ensureSection(t.currentPkg(loc))
	sec.ops = append(sec.ops, trace.OpStep{
		Instruction: sec.instruction,
		Op:          op.String(),
		File:        loc.File,
		Line:        line,
		Function:    funcName,
		Stack:       len(t.m.Values),
		Gas:         gas,
	})
}

// currentPkg is the package of the outermost traced frame, as observe uses.
func (t *Tracer) currentPkg(loc gno.Location) string {
	frames := t.frames()
	if len(frames) > 0 {
		return frames[0].PkgPath
	}
	if loc.PkgPath != "" {
		return loc.PkgPath
	}
	return t.opts.PkgPath
}

// location follows `debugUpdateLocation`, using only exported VM
// state. It is the same algorithm: the block source gives the location, then
// the innermost expression or statement gives the exact line.
func (t *Tracer) location() (gno.Location, uint64) {
	m := t.m
	blk := m.LastBlock()
	if blk == nil {
		return gno.Location{}, 0
	}
	loc := blk.GetSource(m.Store).GetLocation()

	for i := len(m.Exprs) - 1; i >= 0; i-- {
		expr := m.Exprs[i]
		if expr == nil {
			continue
		}
		if l := expr.GetLine(); l > 0 {
			loc.Line = l
			return loc, uint64(l)
		}
	}
	if len(m.Stmts) > 0 {
		if stmt := m.PeekStmt1(); stmt != nil {
			if l := stmt.GetLine(); l > 0 {
				loc.Line = l
				return loc, uint64(l)
			}
		}
	}
	if loc.Line <= 0 {
		return loc, 0
	}
	return loc, uint64(loc.Line)
}

// frames reads the real call stack. `Frame.Func` is the callee, `Frame.Source`
// is the call expression, so its location is the call site. The declaration
// and the call site both come from the frame.
func (t *Tracer) frames() []frameInfo {
	out := make([]frameInfo, 0, len(t.m.Frames))
	prevFile := ""

	for i := range t.m.Frames {
		fr := &t.m.Frames[i]
		if fr.Func == nil {
			continue
		}
		info := frameInfo{
			Name:     string(fr.Func.Name),
			IsNative: fr.Func.IsNative(),
		}
		if src := fr.Func.GetSource(t.m.Store); src != nil {
			if block, ok := src.(gno.BlockNode); ok {
				loc := block.GetLocation()
				info.PkgPath = loc.PkgPath
				info.DeclFile = loc.File
				info.DeclLine = uint64(loc.Line)
			}
		}

		// `Frame.Source` is the call expression, so its line is the call
		// site. The file is the caller's file: a call cannot cross files
		// without going through an imported package, which adds a frame.
		if fr.Source != nil {
			if line := fr.Source.GetLine(); line > 0 && prevFile != "" {
				info.CallFile = prevFile
				info.CallLine = uint64(line)
			}
		}

		// Native stdlib frames have no .gno source, so they are dropped
		// instead of being drawn with an invented file name.
		if info.DeclFile == "" {
			continue
		}

		prevFile = info.DeclFile
		out = append(out, info)
	}
	return out
}

// stepsFor walks the frame chain from the outermost call inward. It emits two
// nodes per frame — a CALL step at the call site, then a declaration step with
// the function name — and finishes with the current source line.
func (t *Tracer) stepsFor(frames []frameInfo, file string, line uint64) []trace.TraceStep {
	steps := make([]trace.TraceStep, 0, len(frames)*2+1)
	for _, fr := range frames {
		name := fr.Name
		if fr.IsNative {
			// A native function has no Gno source. Show it, but do not
			// pretend a file or a line exists.
			if fr.CallLine > 0 {
				steps = append(steps, trace.Step(fr.CallFile, fr.CallLine, true, name))
			}
			steps = append(steps, trace.TraceStep{File: "", Line: 0, Call: false, Function: trace.Fn(name)})
			continue
		}
		if fr.CallLine > 0 && fr.CallFile != "" {
			callStep := trace.Step(fr.CallFile, fr.CallLine, true, name)
			callStep.Realm = fr.PkgPath
			steps = append(steps, callStep)
		}
		declStep := trace.Step(fr.DeclFile, fr.DeclLine, false, name)
		declStep.Realm = fr.PkgPath
		steps = append(steps, declStep)
	}
	steps = append(steps, trace.LineStep(file, line))
	return steps
}

func (t *Tracer) ensureSection(pkg string) *section {
	if t.current != nil && t.current.pkg == pkg {
		return t.current
	}
	if t.current != nil {
		t.sections = append(t.sections, t.current)
		depth := t.current.depth + 1
		t.current = &section{
			pkg:         pkg,
			depth:       depth,
			instruction: uint64(t.opts.Instruction),
			state:       map[string]any{},
		}
		return t.current
	}
	t.current = &section{
		pkg:         pkg,
		depth:       0,
		instruction: uint64(t.opts.Instruction),
		state:       map[string]any{},
	}
	return t.current
}

// locals reads the live block of the current frame. Values are printed with
// the VM's own side-effect-free `Sprint`.
func (t *Tracer) locals() map[string]any {
	defer func() { _ = recover() }()

	blk := t.m.LastBlock()
	if blk == nil || blk.Source == nil {
		return nil
	}
	names := blk.Source.GetBlockNames()
	if len(names) == 0 {
		return nil
	}

	out := make(map[string]any, len(names))
	count := 0
	for _, name := range names {
		n := string(name)
		if n == "" || n == "_" || strings.HasPrefix(n, ".") {
			continue
		}
		idx, ok := blk.Source.GetLocalIndex(name)
		if !ok || int(idx) >= len(blk.Values) {
			continue
		}
		value := blk.Values[idx]
		if !value.IsDefined() {
			continue
		}
		out[n] = formatLocal(value)
		count++
		if count >= 32 {
			break
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// formatLocal prints a block value without running any Gno code.
//
// Reading guest memory directly cannot execute code. The obvious Gno
// equivalent, `TypedValue.Sprint`, calls Eval and can run a
// String method or a realm expression; that re-enters the tracer and, before
// this guard, deadlocked. Only scalar values are rendered. A composite value
// shows its type, which is real information and never a guess.
func formatLocal(tv gno.TypedValue) (s string) {
	defer func() {
		if recover() != nil {
			s = "<unprintable>"
		}
	}()

	if tv.T == nil {
		return ""
	}
	switch tv.T.Kind() {
	case gno.BoolKind:
		s = fmt.Sprint(tv.GetBool())
	case gno.StringKind:
		s = tv.GetString()
	case gno.IntKind:
		s = fmt.Sprint(tv.GetInt())
	case gno.Int8Kind:
		s = fmt.Sprint(tv.GetInt8())
	case gno.Int16Kind:
		s = fmt.Sprint(tv.GetInt16())
	case gno.Int32Kind:
		s = fmt.Sprint(tv.GetInt32())
	case gno.Int64Kind:
		s = fmt.Sprint(tv.GetInt64())
	case gno.UintKind:
		s = fmt.Sprint(tv.GetUint())
	case gno.Uint8Kind:
		s = fmt.Sprint(tv.GetUint8())
	case gno.Uint16Kind:
		s = fmt.Sprint(tv.GetUint16())
	case gno.Uint32Kind:
		s = fmt.Sprint(tv.GetUint32())
	case gno.Uint64Kind:
		s = fmt.Sprint(tv.GetUint64())
	case gno.Float32Kind:
		s = fmt.Sprint(tv.GetFloat32())
	case gno.Float64Kind:
		s = fmt.Sprint(tv.GetFloat64())
	default:
		s = "<" + tv.T.String() + ">"
	}
	if len(s) > 512 {
		s = s[:512] + "..."
	}
	return s
}

// recordLog attaches a log to the location the VM is paused at, which is the
// line that printed it.
func (t *Tracer) recordLog(message string) {
	t.mu.Lock()
	defer t.mu.Unlock()

	if t.finished || t.current == nil {
		return
	}
	message = strings.TrimSpace(message)
	if message == "" {
		return
	}
	t.current.logs = append(t.current.logs, trace.LineLog{
		File:    t.lastFile,
		Line:    t.lastLine,
		Message: message,
	})
}

// logWriter forwards VM output to the user and to the tracer.
type logWriter struct {
	t   *Tracer
	dst io.Writer
}

func (w logWriter) Write(p []byte) (int, error) {
	w.t.recordLog(string(p))
	if w.dst != nil {
		return w.dst.Write(p)
	}
	return len(p), nil
}

// SetStateDiffs records the package state before and after the run, one entry
// per package that changed. The snapshots are real store reads, so a diff never
// invents a value.
func (t *Tracer) SetStateDiffs(diffs []trace.StateDiff) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.stateDiffs = diffs
}

// RecordError marks the current frame as failed with err and stops the run.
func (t *Tracer) RecordError(text string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.errText = text
}

// Finish closes the last section, writes the trace file and the error state
// file, and returns the paths it wrote.
func (t *Tracer) Finish() ([]string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()

	if t.finished {
		return nil, nil
	}
	t.finished = true

	if t.current != nil {
		t.sections = append(t.sections, t.current)
		t.current = nil
	}
	if len(t.sections) == 0 {
		return nil, nil
	}

	if t.opts.OutDir == "" {
		return nil, fmt.Errorf("output directory is empty")
	}
	if err := os.MkdirAll(t.opts.OutDir, 0o755); err != nil {
		return nil, err
	}

	var written []string
	last := len(t.sections) - 1
	for i, sec := range t.sections {
		roots := trace.BuildTraceTree(sec.traces)
		roots = trace.InterpolateLogsAtLine(roots, sec.logs, sec.instruction)

		if t.errText != "" && i == last {
			instruction := sec.instruction
			if len(sec.traces) > 0 {
				instruction = sec.traces[len(sec.traces)-1].Instruction
			}
			roots = trace.PushToLastLeaf(roots, trace.ErrorNode(instruction, t.errText))
		}

		name := trace.FileName(t.opts.TxID, t.opts.Instruction, safeProgram(sec.pkg), sec.depth)
		path := filepath.Join(t.opts.OutDir, name)
		if err := trace.SaveTrace(roots, path); err != nil {
			return written, err
		}
		written = append(written, path)

		if t.opts.Ops && len(sec.ops) > 0 {
			opsPath := filepath.Join(t.opts.OutDir,
				trace.OpsFileName(t.opts.TxID, t.opts.Instruction, safeProgram(sec.pkg)))
			if err := trace.SaveOps(sec.ops, opsPath); err != nil {
				return written, err
			}
			written = append(written, opsPath)
		}

		if t.errText != "" && i == last {
			stateName := trace.StateFileName(t.opts.TxID, t.opts.Instruction, safeProgram(sec.pkg))
			statePath := filepath.Join(t.opts.OutDir, stateName)
			if err := trace.SaveState(sec.state, statePath); err != nil {
				return written, err
			}
			written = append(written, statePath)
		}
	}

	for _, diff := range t.stateDiffs {
		diffPath := filepath.Join(t.opts.OutDir,
			trace.DiffFileName(t.opts.TxID, t.opts.Instruction, safeProgram(diff.Realm)))
		if err := trace.SaveStateDiff(diff, diffPath); err != nil {
			return written, err
		}
		written = append(written, diffPath)
	}

	if err := t.writeManifest(written); err != nil {
		return written, err
	}

	return written, nil
}

// safeProgram makes a package path safe for the four-part file name.
// "/" cannot appear in a file name, and "_" is the field separator, so a
// Gno path (letters, digits, "_", "/") is encoded as "~" and "-". Those two
// characters cannot appear in a Gno package path, so the UI reverses it
// exactly. A dot is left alone so gno.land stays readable.
func safeProgram(pkg string) string {
	out := strings.NewReplacer("/", "~", "_", "-").Replace(strings.TrimSpace(pkg))
	if out == "" {
		return "local"
	}
	return out
}
