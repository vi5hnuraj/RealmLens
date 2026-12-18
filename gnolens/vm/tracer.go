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
	// Metered installs a real gas meter on the machine, so Gas readings are
	// measurements. Without it the VM has no meter and every reading is 0.
	Metered bool
	// GasLimit caps the meter in gas units. 0 means the meter has no limit.
	GasLimit int64
	// CallStates records package-level state at every call boundary (enter
	// and exit). It is off by default, so runs without it write exactly the
	// same files as before. The snapshots are real store reads.
	CallStates bool
	// Stdout receives VM output. Logs are still captured for the trace.
	Stdout io.Writer
	// Deps are packages imported by the traced package. They must be loaded
	// before the traced package runs, as a deployed program would be.
	Deps []Dependency

	// Mode selects the execution entry. "" or "main" keeps the existing
	// package main behavior exactly. "call" reproduces one decoded m_call
	// through the real GnoVM using the fields below. Call mode is always a
	// LOCAL REPRODUCTION, never a historical replay.
	Mode string
	// CallFunc is the exported realm function for call mode.
	CallFunc string
	// CallArgs are the decoded string arguments for CallFunc.
	CallArgs []string
	// Caller is the decoded bech32 transaction sender for call mode. It is
	// not signature-verified locally.
	Caller string
	// CallCoins is the attached coin string, e.g. "10ugnot". Empty means no coins.
	CallCoins string
	// BlockHeight and BlockTimestamp seed the execution context when > 0.
	// Zero keeps the Gno test defaults, and the assumptions say so.
	BlockHeight    int64
	BlockTimestamp int64
	// Assumptions records local-reproduction context limitations for call mode.
	Assumptions []string
	// TxHash, Network and ReconstructionID are optional additive links written
	// into call-mode run metadata for the UI and comparison lookup.
	TxHash           string
	Network          string
	ReconstructionID string
}

// Result reports what a run produced.
type Result struct {
	Files    []string
	Err      string
	Steps    int
	Sections int
	// Metered is true only when a real gas meter ran on the machine.
	Metered bool
	// GasUsed is the meter total. It is 0 when Metered is false.
	GasUsed  int64
	GasLimit int64
	// Mode is "call" for call-mode reproduction, otherwise "main".
	Mode string
	// LocalReproduction is true for call-mode local executions.
	LocalReproduction bool
	// HistoricalReplay is always false: local runs never replay chain state.
	HistoricalReplay bool
	// Assumptions lists context limitations recorded for a call-mode run.
	Assumptions []string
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
	calls       []trace.CallEvent
	// callStates are the package snapshots at each call event, in event
	// order. One baseline snapshot with Seq -1 comes first.
	callStates          []trace.CallStateSnapshot
	callStatesTruncated bool
	state               map[string]trace.Value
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
	frameStack    []frameInfo
	errText       string
	stepBudgetHit bool
	stateDiffs    []trace.StateDiff
	// statePaths are the packages read at call boundaries, and baselineState
	// is their state before the traced run started.
	statePaths    []string
	baselineState map[string]map[string]string
	// inObserve guards against re-entry. Printing a value can run Gno code
	// (Eval), and that code calls Machine.Debug, which calls back here.
	inObserve bool
}

// maxCallStateSnapshots bounds the memory a long run can spend on call-boundary
// state. When the cap is reached the file says it was truncated.
const maxCallStateSnapshots = 5000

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

	// Entry and exit come from the frame stack itself, so a nested call is
	// recorded without any realm event.
	t.trackCalls(frames, sec)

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

	// The innermost frame names the realm that ran this operation; the
	// outermost frame names the section, as observe uses. Both come from the
	// live frame stack.
	frames := t.frames()
	pkg := t.opts.PkgPath
	realm := ""
	if len(frames) > 0 {
		pkg = frames[0].PkgPath
		realm = frames[len(frames)-1].PkgPath
	}
	if pkg == "" {
		pkg = loc.PkgPath
	}
	if realm == "" {
		realm = loc.PkgPath
	}

	sec := t.ensureSection(pkg)
	sec.ops = append(sec.ops, trace.OpStep{
		Instruction: sec.instruction,
		Op:          op.String(),
		File:        loc.File,
		Line:        line,
		Function:    funcName,
		Realm:       realm,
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
			state:       map[string]trace.Value{},
		}
		return t.current
	}
	t.current = &section{
		pkg:         pkg,
		depth:       0,
		instruction: uint64(t.opts.Instruction),
		state:       map[string]trace.Value{},
	}
	return t.current
}

// locals reads the live block of the current frame and renders each value as
// a bounded tree. See renderValue for the limits and the no-code-execution
// rule.
func (t *Tracer) locals() map[string]trace.Value {
	defer func() { _ = recover() }()

	blk := t.m.LastBlock()
	if blk == nil || blk.Source == nil {
		return nil
	}
	names := blk.Source.GetBlockNames()
	if len(names) == 0 {
		return nil
	}

	out := make(map[string]trace.Value, len(names))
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
		out[n] = renderValue(value)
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

// trackCalls compares the current frame stack with the previous pause and
// records a function entry or exit for each change. The frame stack is the
// VM's own data; no realm event is involved.
func (t *Tracer) trackCalls(frames []frameInfo, sec *section) {
	common := 0
	for common < len(t.frameStack) && common < len(frames) &&
		frameKey(t.frameStack[common]) == frameKey(frames[common]) {
		common++
	}

	emitted := make([]trace.CallEvent, 0, len(frames))

	// The deepest frames that are gone have returned.
	for i := len(t.frameStack) - 1; i >= common; i-- {
		fr := t.frameStack[i]
		ev := t.appendCall(sec, trace.CallEvent{
			Kind:     "exit",
			Depth:    i,
			Function: fr.Name,
			Realm:    fr.PkgPath,
			File:     fr.DeclFile,
			Line:     fr.DeclLine,
			Native:   fr.IsNative,
		})
		emitted = append(emitted, ev)
	}

	// The new frames have been entered, outermost first.
	for i := common; i < len(frames); i++ {
		fr := frames[i]
		ev := trace.CallEvent{
			Kind:     "enter",
			Depth:    i,
			Function: fr.Name,
			Realm:    fr.PkgPath,
			File:     fr.DeclFile,
			Line:     fr.DeclLine,
			Native:   fr.IsNative,
		}
		if i > 0 {
			caller := frames[i-1]
			ev.CallerFunc = caller.Name
			ev.CallerFile = fr.CallFile
			ev.CallerLine = fr.CallLine
			ev.CrossRealm = caller.PkgPath != "" && fr.PkgPath != "" &&
				caller.PkgPath != fr.PkgPath
		}
		ev = t.appendCall(sec, ev)
		emitted = append(emitted, ev)
	}
	t.frameStack = frames

	// Record the package state at every call boundary that was just emitted.
	// This is a real store read taken at the pause, not a reconstruction.
	if t.opts.CallStates && len(t.statePaths) > 0 {
		if len(sec.callStates) == 0 && t.baselineState != nil {
			sec.callStates = append(sec.callStates, trace.CallStateSnapshot{
				Instruction: sec.instruction,
				Seq:         -1,
				Kind:        "baseline",
				Packages:    copyPackages(t.baselineState),
			})
		}
		for _, ev := range emitted {
			if len(sec.callStates) >= maxCallStateSnapshots {
				sec.callStatesTruncated = true
				break
			}
			snap := trace.CallStateSnapshot{
				Instruction: sec.instruction,
				Seq:         ev.Seq,
				Kind:        ev.Kind,
				Depth:       ev.Depth,
				Function:    ev.Function,
				Realm:       ev.Realm,
				File:        ev.File,
				Line:        ev.Line,
				Packages:    snapshotPackages(t.m, t.statePaths),
			}
			sec.callStates = append(sec.callStates, snap)
		}
	}
}

// copyPackages copies the two map levels so later reads cannot change a stored
// baseline.
func copyPackages(in map[string]map[string]string) map[string]map[string]string {
	out := make(map[string]map[string]string, len(in))
	for pkg, values := range in {
		inner := make(map[string]string, len(values))
		for name, value := range values {
			inner[name] = value
		}
		out[pkg] = inner
	}
	return out
}

// SetCallStateBase tells the tracer which packages to snapshot at call
// boundaries and what their state was before the run.
func (t *Tracer) SetCallStateBase(paths []string, baseline map[string]map[string]string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.statePaths = append([]string(nil), paths...)
	t.baselineState = copyPackages(baseline)
}

// frameKey identifies a frame for the stack comparison.
func frameKey(fr frameInfo) string {
	return fr.PkgPath + "|" + fr.Name + "|" + fr.DeclFile + "|" +
		fmt.Sprint(fr.DeclLine)
}

func (t *Tracer) appendCall(sec *section, ev trace.CallEvent) trace.CallEvent {
	ev.Instruction = sec.instruction
	ev.Seq = len(sec.calls)
	sec.calls = append(sec.calls, ev)
	return ev
}

// buildRunMeta reads the machine's gas meter, so a metered run reports the
// meter's own total and an unmetered run says metered=false.
func (t *Tracer) buildRunMeta() trace.RunMeta {
	meta := trace.RunMeta{
		FormatVersion: trace.RunFormatVersion,
		TraceID:       t.opts.TxID,
		Package:       t.opts.PkgPath,
		Instruction:   uint64(t.opts.Instruction),
		Steps:         t.steps,
		Sections:      len(t.sections),
		Panic:         t.errText,
		Engine:        "gnolens",
		Version:       "3.0",
	}
	if t.opts.Mode == "call" {
		meta.ExecutionMode = "call"
		meta.Source = "local-reproduction"
		meta.LocalReproduction = true
		historicalReplay := false
		meta.HistoricalReplay = &historicalReplay
		meta.Assumptions = append([]string(nil), t.opts.Assumptions...)
		meta.ReconstructionInputs = reconstructionInputsFor(t.opts)
		meta.TxHash = t.opts.TxHash
		meta.Network = t.opts.Network
		meta.ReconstructionID = t.opts.ReconstructionID
	}
	if !t.opts.Metered || t.m == nil || t.m.GasMeter == nil {
		return meta
	}
	meta.Metered = true
	meta.GasLimit = t.opts.GasLimit
	meta.GasUsed = int64(t.m.GasMeter.GasConsumed())
	meta.OutOfGas = t.m.GasMeter.IsOutOfGas()
	return meta
}

// formatLocal prints a block value without running any Gno code.
//
// Reading guest memory directly cannot execute code. The obvious Gno
// equivalent, `TypedValue.Sprint`, calls Eval and can run a
// String method or a realm expression; that re-enters the tracer and, before
// this guard, deadlocked. Only scalar values are rendered. A composite value
// shows its type, which is real information and never a guess.
func formatLocal(tv gno.TypedValue) string {
	return scalarText(tv)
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

		if len(sec.calls) > 0 {
			callsPath := filepath.Join(t.opts.OutDir,
				trace.CallFileName(t.opts.TxID, t.opts.Instruction, safeProgram(sec.pkg)))
			if err := trace.SaveCalls(sec.calls, callsPath); err != nil {
				return written, err
			}
			written = append(written, callsPath)
		}

		if t.opts.CallStates && len(sec.callStates) > 0 {
			statesPath := filepath.Join(t.opts.OutDir,
				trace.CallStatesFileName(t.opts.TxID, t.opts.Instruction, safeProgram(sec.pkg)))
			doc := trace.CallStatesFile{
				Snapshots: sec.callStates,
				Truncated: sec.callStatesTruncated,
				Note:      "package state read from the VM store at each call boundary",
			}
			if err := trace.SaveCallStates(doc, statesPath); err != nil {
				return written, err
			}
			written = append(written, statesPath)
		}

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

	metaPath := filepath.Join(t.opts.OutDir,
		trace.RunFileName(t.opts.TxID, t.opts.Instruction, safeProgram(t.opts.PkgPath)))
	if err := trace.SaveRunMeta(t.buildRunMeta(), metaPath); err != nil {
		return written, err
	}
	written = append(written, metaPath)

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
