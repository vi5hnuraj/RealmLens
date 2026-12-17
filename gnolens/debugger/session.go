package debugger

import (
	"crypto/subtle"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gnolang/gno/gnovm/pkg/gnoenv"
	gno "github.com/gnolang/gno/gnovm/pkg/gnolang"
	"github.com/gnolang/gno/gnovm/pkg/test"
	"github.com/gnolang/gno/tm2/pkg/std"
	"github.com/realmlens/gnolens/trace"
	"github.com/realmlens/gnolens/vm"
)

const (
	maxStoredFrames = 32
	maxFrameLocals  = 16
	maxBreakpoints  = 64
	maxLogs         = 200
	maxLogBytes     = 500
	maxSessions     = 4

	resumeTimeout  = 300 * time.Millisecond
	commandTimeout = 5 * time.Second
	stopTimeout    = 5 * time.Second
)

type stopPanic struct {
	status  Status
	reason  string
	message string
}

type locKey struct {
	pkg  string
	file string
	line int
}

type snapshot struct {
	location        Location
	frames          []Frame
	frameCount      int
	framesTruncated bool
	messages        []string
}

// Session is one independent local GnoVM run with the debugger enabled.
type Session struct {
	id      string
	token   string
	info    PackageInfo
	sources map[string]map[string]string // pkgPath -> base file -> text
	files   []SourceFile

	m       *gno.Machine
	maxStep int

	mu              sync.Mutex
	cond            *sync.Cond
	changeCh        chan struct{}
	done            chan struct{}
	terminal        bool
	status          Status
	reason          string
	rev             uint64
	pendingCmd      string
	pauseRequested  bool
	mode            string
	startDepth      int
	overLoc         locKey
	pauseLoc        locKey
	lastReadLoc     locKey
	lastReadSet     bool
	movedSincePause bool
	stopRequested   bool
	steps           int
	breakpoints     []Breakpoint
	nextBP          int
	logs            []string
	errText         string
	snap            snapshot
	dbgLoc          Location
	gnoLoc          Location
	outBuf          string
	updatedAt       time.Time
	lastActive      time.Time
}

type logSink struct{ s *Session }

func (l logSink) Write(p []byte) (int, error) {
	l.s.appendLog(string(p))
	return len(p), nil
}

func (s *Session) appendLog(text string) {
	text = strings.TrimSpace(text)
	if text == "" {
		return
	}
	if len(text) > maxLogBytes {
		text = text[:maxLogBytes] + "..."
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.logs) >= maxLogs {
		copy(s.logs, s.logs[1:])
		s.logs = s.logs[:len(s.logs)-1]
	}
	s.logs = append(s.logs, text)
}

// Write receives Gno's own debugger text. The session does not store the
// listing text, but it reads the debugger's own location header (the same
// location Gno uses for breakpoints and stepping). That header is the only
// public way to read the debugger's current Location because its loc field is
// private. Other text, prompts and source listings are discarded.
func (s *Session) Write(p []byte) (int, error) {
	s.outBuf += string(p)
	for {
		i := strings.IndexByte(s.outBuf, '\n')
		if i < 0 {
			break
		}
		line := strings.TrimRight(s.outBuf[:i], "\r")
		s.outBuf = s.outBuf[i+1:]
		if loc, ok := parseDebugHeader(line); ok {
			s.gnoLoc = loc
		}
	}
	// Drop prompt fragments so the partial buffer cannot grow over a long run.
	s.outBuf = strings.ReplaceAll(s.outBuf, "dbg> ", "")
	if len(s.outBuf) > 4096 {
		s.outBuf = ""
	}
	return len(p), nil
}

// parseDebugHeader reads Gno's debugLineInfo output line:
//
//	> <pkg>.<func>() gno.land/r/demo/pkg/file.gno:12:4
func parseDebugHeader(line string) (Location, bool) {
	if !strings.HasPrefix(line, "> ") {
		return Location{}, false
	}
	rest := strings.TrimPrefix(line, "> ")
	space := strings.LastIndexByte(rest, ' ')
	if space < 0 {
		return Location{}, false
	}
	pathPos := rest[space+1:]
	lastColon := strings.LastIndexByte(pathPos, ':')
	if lastColon <= 0 {
		return Location{}, false
	}
	colText := pathPos[lastColon+1:]
	beforeCol := pathPos[:lastColon]
	lineColon := strings.LastIndexByte(beforeCol, ':')
	if lineColon <= 0 {
		return Location{}, false
	}
	lineText := beforeCol[lineColon+1:]
	path := beforeCol[:lineColon]
	slash := strings.LastIndexByte(path, '/')
	if slash <= 0 {
		return Location{}, false
	}
	lineNum, err1 := strconv.Atoi(lineText)
	colNum, err2 := strconv.Atoi(colText)
	if err1 != nil || err2 != nil || lineNum <= 0 {
		return Location{}, false
	}
	return Location{
		PkgPath: path[:slash],
		File:    path[slash+1:],
		Line:    lineNum,
		Column:  colNum,
	}, true
}

func newSession(id, token string, mainEntry packageEntry, deps []packageEntry, maxSteps int, inputs []BreakpointInput) (*Session, error) {
	all := make([]packageEntry, 0, len(deps)+1)
	all = append(all, deps...)
	all = append(all, mainEntry)

	s := &Session{
		id:         id,
		token:      token,
		info:       mainEntry.Info,
		sources:    make(map[string]map[string]string, len(all)),
		maxStep:    maxSteps,
		status:     StatusStarting,
		mode:       "entry",
		done:       make(chan struct{}),
		nextBP:     1,
		updatedAt:  time.Now(),
		lastActive: time.Now(),
	}
	s.cond = sync.NewCond(&s.mu)
	s.changeCh = make(chan struct{})
	s.files = make([]SourceFile, 0)
	s.sources[mainEntry.Info.PkgPath] = mainEntry.Sources
	for _, f := range mainEntry.Info.Files {
		s.files = append(s.files, f)
	}
	for _, dep := range deps {
		s.sources[dep.Info.PkgPath] = dep.Sources
		s.files = append(s.files, dep.Info.Files...)
	}
	sort.Slice(s.files, func(i, j int) bool {
		if s.files[i].PkgPath != s.files[j].PkgPath {
			return s.files[i].PkgPath < s.files[j].PkgPath
		}
		return s.files[i].File < s.files[j].File
	})

	_, store := test.TestStore(gnoenv.RootDir(), io.Discard, nil)
	m := test.Machine(store, logSink{s: s}, mainEntry.Info.PkgPath, false, nil)
	s.m = m

	for _, dep := range deps {
		mpkg, err := readMemPackage(dep.Dir, dep.Info.PkgPath)
		if err != nil {
			return nil, errf("invalid-package", "dependency %s: %v", dep.Info.PkgPath, err)
		}
		if err := runSafely(m, func() { m.RunMemPackage(mpkg, true) }); err != nil {
			return nil, errf("invalid-package", "dependency %s: %v", dep.Info.PkgPath, err)
		}
	}

	mpkg, err := readMemPackage(mainEntry.Dir, mainEntry.Info.PkgPath)
	if err != nil {
		return nil, errf("invalid-package", "%v", err)
	}
	if err := runSafely(m, func() { m.RunMemPackage(mpkg, true) }); err != nil {
		return nil, errf("invalid-package", "package init: %v", err)
	}
	if strings.HasPrefix(mainEntry.Info.PkgPath, "gno.land/r/") {
		if pv := m.Store.GetPackage(mainEntry.Info.PkgPath, false); pv != nil {
			m.SetActivePackage(pv)
		}
	}

	if err := s.setBreakpointsLocked(inputs); err != nil {
		return nil, err
	}

	s.m.Debugger.Enable(s, s, func(pkgPath, file string) string {
		if files := s.sources[pkgPath]; files != nil {
			if text, ok := files[baseOf(file)]; ok {
				return text
			}
		}
		return ""
	})
	return s, nil
}

func (s *Session) start() {
	go func() {
		var final *snapshot
		defer func() {
			r := recover()
			if r != nil {
				if sp, ok := r.(stopPanic); ok {
					final = s.captureFinal()
					s.finish(sp.status, sp.reason, sp.message, final)
					return
				}
				final = s.captureFinal()
				s.finish(StatusFailed, "panic", vm.PanicText(s.m, r), final)
				return
			}
			final = s.captureFinal()
			s.finish(StatusFinished, "completed", "", final)
		}()
		if strings.HasPrefix(s.info.PkgPath, "gno.land/r/") {
			s.m.RunMainMaybeCrossing()
		} else {
			s.m.RunMain()
		}
	}()
}

func readMemPackage(dir, pkgPath string) (*std.MemPackage, error) {
	mpkg, err := gno.ReadMemPackage(dir, pkgPath, gno.MPUserProd)
	if err != nil {
		return nil, fmt.Errorf("read package: %w", err)
	}
	hasMod := false
	for _, f := range mpkg.Files {
		if f.Name == "gnomod.toml" {
			hasMod = true
			break
		}
	}
	if !hasMod {
		mpkg.Files = append(mpkg.Files, &std.MemFile{
			Name: "gnomod.toml",
			Body: gno.GenGnoModLatest(pkgPath),
		})
	}
	return mpkg, nil
}

func runSafely(m *gno.Machine, fn func()) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%s", vm.PanicText(m, r))
		}
	}()
	fn()
	return nil
}

// Read is the Gno debugger command channel. It is called at the initial
// debugger entry and at every source-line pause produced by Gno's "step"
// command. The session returns "s" so every line is a real checkpoint where
// pause, stop, breakpoints and stepping modes are decided.
func (s *Session) Read(p []byte) (int, error) {
	s.mu.Lock()
	if s.stopRequested {
		s.mu.Unlock()
		panic(stopPanic{status: StatusStopped, reason: "stop"})
	}
	loc := s.currentLocation()
	depth := s.depth()
	key := locKey{pkg: loc.PkgPath, file: loc.File, line: loc.Line}
	if s.lastReadSet && key != s.lastReadLoc {
		s.movedSincePause = true
	}
	s.lastReadLoc = key
	s.lastReadSet = true
	s.steps++
	if s.steps > s.maxStep {
		n := s.maxStep
		s.mu.Unlock()
		panic(stopPanic{
			status:  StatusFailed,
			reason:  "limit",
			message: fmt.Sprintf("Debugger step limit reached (%d source-line checkpoints).", n),
		})
	}
	reason, pause := s.shouldPauseLocked(loc, depth)
	if s.mode == "entry" && (loc.File == "" || loc.Line == 0) {
		// The very first debugger callback can run before the VM has a
		// source location. Walk forward to the first real source line.
		pause = false
	}
	if !pause {
		s.mu.Unlock()
		return copy(p, "s\n"), nil
	}

	snap := s.captureAt(loc)
	s.snap = snap
	s.status = StatusPaused
	s.reason = reason
	s.pauseLoc = key
	s.movedSincePause = false
	if reason == "pause" {
		s.pauseRequested = false
	}
	s.rev++
	s.updatedAt = time.Now()
	s.lastActive = s.updatedAt
	s.bumpLocked()

	for s.pendingCmd == "" && !s.stopRequested {
		s.cond.Wait()
	}
	if s.stopRequested {
		s.mu.Unlock()
		panic(stopPanic{status: StatusStopped, reason: "stop"})
	}
	cmd := s.pendingCmd
	s.pendingCmd = ""
	s.applyCommandLocked(cmd, snap.location, depth)
	s.mu.Unlock()
	return copy(p, "s\n"), nil
}

func (s *Session) applyCommandLocked(cmd string, loc Location, depth int) {
	s.mode = "continue"
	switch cmd {
	case "stepInto":
		s.mode = "into"
	case "stepOver":
		s.mode = "over"
		s.startDepth = depth
		s.overLoc = locKey{pkg: loc.PkgPath, file: loc.File, line: loc.Line}
	case "stepOut":
		s.mode = "out"
		s.startDepth = depth
	}
	s.reason = ""
	s.status = StatusRunning
	s.rev++
	s.updatedAt = time.Now()
	s.lastActive = s.updatedAt
	s.bumpLocked()
}

func (s *Session) shouldPauseLocked(loc Location, depth int) (string, bool) {
	if s.mode == "entry" {
		return "entry", true
	}
	if s.pauseRequested {
		return "pause", true
	}
	key := locKey{pkg: loc.PkgPath, file: loc.File, line: loc.Line}
	leftLine := key != s.pauseLoc || s.movedSincePause
	if leftLine && s.atBreakpointLocked(loc) {
		return "breakpoint", true
	}
	switch s.mode {
	case "into":
		if leftLine {
			return "step", true
		}
	case "over":
		if depth <= s.startDepth && key != s.overLoc {
			return "step", true
		}
	case "out":
		if depth < s.startDepth {
			return "step", true
		}
	}
	return "", false
}

func (s *Session) atBreakpointLocked(loc Location) bool {
	if loc.File == "" || loc.Line == 0 {
		return false
	}
	for _, bp := range s.breakpoints {
		if bp.Line != loc.Line || bp.File != loc.File {
			continue
		}
		if bp.PkgPath == "" || bp.PkgPath == loc.PkgPath {
			return true
		}
	}
	return false
}

func (s *Session) depth() int {
	n := 0
	for i := range s.m.Frames {
		if s.m.Frames[i].Func != nil {
			n++
		}
	}
	return n
}

func (s *Session) hasSource(pkgPath, file string) bool {
	if files := s.sources[pkgPath]; files != nil {
		_, ok := files[file]
		return ok
	}
	for _, files := range s.sources {
		if _, ok := files[file]; ok {
			return true
		}
	}
	return false
}

// currentLocation reads the real source location from the paused machine.
// Like Gno's debugUpdateLocation, it keeps the previous line when the block
// base has no line yet, and takes the exact line from the innermost expression
// or the next statement. This avoids falling back to a function declaration
// line between operations.
func (s *Session) currentLocation() Location {
	m := s.m
	if m == nil {
		return Location{Available: false, Note: "The VM did not start."}
	}
	blk := m.LastBlock()
	if blk == nil {
		return Location{Available: false, Note: "The VM has no active block at this point."}
	}
	src := blk.GetSource(m.Store)
	if src == nil {
		return Location{Available: false, Note: "The VM reported no source for the current block."}
	}
	raw := src.GetLocation()
	pkgPath := raw.PkgPath
	file := baseOf(raw.File)
	if pkgPath == "" || file == "" {
		if p, f := s.topFrameSource(); p != "" || f != "" {
			if pkgPath == "" {
				pkgPath = p
			}
			if file == "" {
				file = f
			}
		}
	}

	// Prefer the debugger's own location header when it is available. It is
	// the exact location the Gno debugger compares for stepping and that the
	// user sees in `gno run -debug`. The block/expression calculation below
	// remains as the fallback for the first callback before a header.
	if s.gnoLoc.File != "" && s.gnoLoc.Line > 0 {
		loc := s.gnoLoc
		loc.Available = s.hasSource(loc.PkgPath, loc.File)
		loc.Note = ""
		if !loc.Available {
			loc.Note = "Source is not available for this location in the loaded package sources."
		}
		s.dbgLoc = loc
		return loc
	}

	prev := s.dbgLoc
	needReset := prev.PkgPath == "" || (pkgPath != "" && pkgPath != prev.PkgPath) || (file != "" && file != prev.File)
	locPkg, locFile, line, col := prev.PkgPath, prev.File, prev.Line, prev.Column
	if needReset {
		locPkg, locFile = pkgPath, file
		line, col = raw.Line, raw.Column
	}
	if line == 0 && raw.Line > 0 {
		line, col = raw.Line, raw.Column
	}
	if locPkg == "" {
		locPkg = pkgPath
	}
	if locFile == "" {
		locFile = file
	}

	exprFound := false
	for i := len(m.Exprs) - 1; i >= 0; i-- {
		expr := m.Exprs[i]
		if expr == nil {
			continue
		}
		if l := expr.GetLine(); l > 0 {
			// Gno's debugUpdateLocation updates the line only when the
			// expression has a column. A node with line but no column keeps
			// the previous real location instead of jumping backward.
			if c := expr.GetColumn(); c > 0 {
				line = l
				col = c
			}
			exprFound = true
			break
		}
	}
	if !exprFound && len(m.Stmts) > 0 {
		if stmt := m.PeekStmt1(); stmt != nil {
			if l := stmt.GetLine(); l > 0 {
				if c := stmt.GetColumn(); c > 0 {
					line = l
					col = c
				}
			}
		}
	}

	if locFile == "" || line <= 0 {
		s.dbgLoc = Location{
			Available: false,
			PkgPath:   locPkg,
			File:      locFile,
			Note:      "The VM reported no source location at this point.",
		}
		return s.dbgLoc
	}
	out := Location{PkgPath: locPkg, File: locFile, Line: line, Column: col}
	if s.hasSource(locPkg, locFile) {
		out.Available = true
	} else {
		out.Note = "Source is not available for this location in the loaded package sources."
	}
	s.dbgLoc = out
	return out
}

func (s *Session) topFrameSource() (string, string) {
	for i := len(s.m.Frames) - 1; i >= 0; i-- {
		fr := &s.m.Frames[i]
		if fr.Func == nil {
			continue
		}
		if src := fr.Func.GetSource(s.m.Store); src != nil {
			if block, ok := src.(gno.BlockNode); ok {
				loc := block.GetLocation()
				return loc.PkgPath, baseOf(loc.File)
			}
		}
		if fr.Func.FileName != "" {
			return fr.Func.PkgPath, baseOf(fr.Func.FileName)
		}
	}
	return "", ""
}

// captureFinal reads a last snapshot on the session goroutine after the VM
// stops. A panic inside inspection must never hide the original VM result.
func (s *Session) captureFinal() (snap *snapshot) {
	defer func() { _ = recover() }()
	loc := s.currentLocation()
	out := s.captureAt(loc)
	return &out
}

type rawFrame struct {
	origIndex   int
	numBlocks   int
	function    string
	pkgPath     string
	declFile    string
	declLine    int
	callFile    string
	callLine    int
	isNative    bool
	activeBlock *gno.Block
}

func (s *Session) captureAt(loc Location) snapshot {
	out := snapshot{location: loc, frames: []Frame{}, messages: []string{}}
	m := s.m
	if m == nil {
		out.messages = append(out.messages, "The VM is not available.")
		return out
	}

	raw := make([]rawFrame, 0, len(m.Frames))
	lastDeclFile := ""
	for i := range m.Frames {
		fr := &m.Frames[i]
		if fr.Func == nil {
			continue
		}
		info := rawFrame{
			origIndex: i,
			numBlocks: fr.NumBlocks,
			function:  string(fr.Func.Name),
			pkgPath:   fr.Func.PkgPath,
			isNative:  fr.Func.IsNative(),
		}
		if src := fr.Func.GetSource(m.Store); src != nil {
			if block, ok := src.(gno.BlockNode); ok {
				decl := block.GetLocation()
				info.declFile = baseOf(decl.File)
				info.declLine = decl.Line
				if info.pkgPath == "" {
					info.pkgPath = decl.PkgPath
				}
			}
		}
		if info.declFile == "" && fr.Func.FileName != "" {
			info.declFile = baseOf(fr.Func.FileName)
		}
		if fr.Source != nil {
			if line := fr.Source.GetLine(); line > 0 && lastDeclFile != "" {
				info.callFile = lastDeclFile
				info.callLine = line
			}
		}
		if info.declFile != "" {
			lastDeclFile = info.declFile
		}
		raw = append(raw, info)
	}
	// A frame's call site is the call expression stored on the next inner
	// frame; expose it on the caller frame for display and frame selection.
	for j := 0; j+1 < len(raw); j++ {
		if raw[j].callLine == 0 && raw[j+1].callLine > 0 {
			raw[j].callFile = raw[j+1].callFile
			raw[j].callLine = raw[j+1].callLine
		}
	}
	out.frameCount = len(raw)
	if len(raw) > maxStoredFrames {
		out.framesTruncated = true
		out.messages = append(out.messages, fmt.Sprintf("Frame list truncated to %d frames.", maxStoredFrames))
		raw = raw[len(raw)-maxStoredFrames:]
	}
	if len(raw) == 0 {
		out.messages = append(out.messages, "The VM reported no named call frames.")
		return out
	}

	// Active block for each frame: the innermost frame uses the last block.
	// An outer frame uses the last block that existed when the next frame
	// was pushed, which is the block active at that call site.
	for j := range raw {
		if j == len(raw)-1 {
			raw[j].activeBlock = m.LastBlock()
			continue
		}
		next := raw[j+1]
		if next.numBlocks > 0 && next.numBlocks-1 < len(m.Blocks) {
			raw[j].activeBlock = m.Blocks[next.numBlocks-1]
		} else if raw[j].numBlocks >= 0 && raw[j].numBlocks < len(m.Blocks) {
			raw[j].activeBlock = m.Blocks[raw[j].numBlocks]
		}
	}

	blockIdx := make(map[*gno.Block]int, len(m.Blocks))
	for i, b := range m.Blocks {
		blockIdx[b] = i
	}

	for j := len(raw) - 1; j >= 0; j-- {
		rf := raw[j]
		frame := Frame{
			Index:     len(out.frames),
			Function:  rf.function,
			PkgPath:   rf.pkgPath,
			IsNative:  rf.isNative,
			DeclFile:  rf.declFile,
			DeclLine:  rf.declLine,
			CallFile:  rf.callFile,
			CallLine:  rf.callLine,
			Variables: map[string]trace.Value{},
		}
		isTop := len(out.frames) == 0
		if isTop {
			if loc.Available || loc.File != "" {
				frame.File = loc.File
				frame.Line = loc.Line
			} else {
				frame.File = rf.declFile
				frame.Line = rf.declLine
			}
		} else if rf.callLine > 0 && rf.callFile != "" {
			frame.File = rf.callFile
			frame.Line = rf.callLine
		} else {
			frame.File = rf.declFile
			frame.Line = rf.declLine
		}
		if rf.isNative {
			frame.Note = "Native function: GnoVM exposes no Gno source or locals for this frame."
		}
		if rf.activeBlock != nil {
			vars, truncated := s.collectLocals(m, rf.activeBlock, rf.numBlocks, blockIdx)
			frame.Variables = vars
			frame.Truncated = truncated
			if truncated {
				frame.Note = "Local variable list truncated."
			}
		} else {
			frame.Note = "No active block is available for this frame."
		}
		out.frames = append(out.frames, frame)
	}
	return out
}

// collectLocals reads names from the paused frame's active block and its
// parent blocks, stopping at the frame's first block. Values use the safe
// reader from vm.RenderValue and never run Gno code.
func (s *Session) collectLocals(m *gno.Machine, blk *gno.Block, frameStart int, blockIdx map[*gno.Block]int) (map[string]trace.Value, bool) {
	out := make(map[string]trace.Value)
	if blk == nil {
		return out, false
	}
	count := 0
	truncated := false
	cur := blk
	for cur != nil {
		if idx, ok := blockIdx[cur]; ok && idx < frameStart {
			break
		}
		src := cur.GetSource(m.Store)
		if bn, ok := src.(gno.BlockNode); ok {
			for _, name := range bn.GetBlockNames() {
				n := string(name)
				if n == "" || n == "_" || strings.HasPrefix(n, ".") {
					continue
				}
				// Gno's preprocessor renames loop variables to <name>.loopvar.
				// Show the source-level name instead of the compiler name.
				n = strings.TrimSuffix(n, ".loopvar")
				if n == "" {
					continue
				}
				if _, exists := out[n]; exists {
					continue
				}
				idx, ok := bn.GetLocalIndex(name)
				if !ok || int(idx) >= len(cur.Values) {
					continue
				}
				tv := cur.Values[idx]
				if !tv.IsDefined() {
					continue
				}
				if count >= maxFrameLocals {
					truncated = true
					break
				}
				out[n] = vm.RenderValue(tv)
				count++
			}
		}
		parent, ok := cur.Parent.(*gno.Block)
		if !ok || parent == nil {
			break
		}
		cur = parent
	}
	return out, truncated
}

func (s *Session) finish(status Status, reason, errText string, final *snapshot) {
	if s.m != nil {
		s.m.Debugger.Disable()
	}
	s.mu.Lock()
	if s.terminal {
		s.mu.Unlock()
		return
	}
	s.terminal = true
	s.status = status
	s.reason = reason
	s.errText = errText
	if final != nil && (len(final.frames) > 0 || final.location.Available || !s.snap.location.Available) {
		s.snap = *final
	}
	s.rev++
	s.updatedAt = time.Now()
	s.lastActive = s.updatedAt
	close(s.done)
	s.bumpLocked()
	s.cond.Broadcast()
	s.mu.Unlock()
}

func (s *Session) bumpLocked() {
	close(s.changeCh)
	s.changeCh = make(chan struct{})
}

// State returns the latest immutable snapshot.
func (s *Session) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastActive = time.Now()
	return s.stateLocked()
}

func (s *Session) stateLocked() State {
	bps := make([]Breakpoint, len(s.breakpoints))
	copy(bps, s.breakpoints)
	files := make([]SourceFile, len(s.files))
	copy(files, s.files)
	logs := make([]string, len(s.logs))
	copy(logs, s.logs)
	frames := make([]Frame, len(s.snap.frames))
	copy(frames, s.snap.frames)
	msgs := make([]string, len(s.snap.messages))
	copy(msgs, s.snap.messages)

	reason := s.reason
	st := s.status
	if st == StatusFailed && reason == "" {
		reason = "panic"
	}
	if st == StatusFinished && reason == "" {
		reason = "completed"
	}
	return State{
		SessionID:       s.id,
		Status:          st,
		Reason:          reason,
		PackageID:       s.info.ID,
		PkgPath:         s.info.PkgPath,
		Location:        s.snap.location,
		Frames:          frames,
		FrameCount:      s.snap.frameCount,
		FramesTruncated: s.snap.framesTruncated,
		Breakpoints:     bps,
		Files:           files,
		Logs:            logs,
		Error:           s.errText,
		Messages:        msgs,
		Revision:        s.rev,
		Steps:           s.steps,
		UpdatedAt:       s.updatedAt.UnixMilli(),
	}
}

func (s *Session) waitSettled(timeout time.Duration) State {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.status == StatusRunning || s.status == StatusStarting {
		ch := s.changeCh
		s.mu.Unlock()
		select {
		case <-ch:
			s.mu.Lock()
		case <-timer.C:
			s.mu.Lock()
			return s.stateLocked()
		}
	}
	return s.stateLocked()
}

// Command sends one execution control command. It returns the state when the
// session settles or when the command wait timeout expires while running.
func (s *Session) Command(action string) (State, error) {
	switch action {
	case "continue", "pause", "stepInto", "stepOver", "stepOut":
	default:
		return State{}, errf("invalid-state", "Unknown debugger action %q.", action)
	}
	s.mu.Lock()
	s.lastActive = time.Now()
	if action == "pause" {
		if s.status == StatusPaused || s.terminal || s.status == StatusStarting {
			st := s.stateLocked()
			s.mu.Unlock()
			return st, nil
		}
		s.pauseRequested = true
		s.mu.Unlock()
		return s.waitSettled(commandTimeout), nil
	}
	if s.status != StatusPaused {
		st := s.stateLocked()
		s.mu.Unlock()
		return st, errf("invalid-state", "The session is %s. Pause before stepping or continuing.", s.status)
	}
	if s.pendingCmd != "" {
		st := s.stateLocked()
		s.mu.Unlock()
		return st, errf("invalid-state", "A debugger command is already pending.")
	}
	s.pendingCmd = action
	s.status = StatusRunning
	s.reason = ""
	s.rev++
	s.updatedAt = time.Now()
	s.bumpLocked()
	s.cond.Broadcast()
	s.mu.Unlock()
	// Return quickly when the VM keeps running (long loop without a hit) so
	// the client can show the running state and send Pause or Stop. Clients
	// poll state while running, and a quick breakpoint hit still returns
	// paused in this same response.
	return s.waitSettled(resumeTimeout), nil
}

// SetBreakpoints replaces all breakpoints after validating each against loaded
// source files and real line counts.
func (s *Session) SetBreakpoints(inputs []BreakpointInput) (State, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lastActive = time.Now()
	if err := s.setBreakpointsLocked(inputs); err != nil {
		return State{}, err
	}
	s.rev++
	s.updatedAt = time.Now()
	s.bumpLocked()
	return s.stateLocked(), nil
}

func (s *Session) setBreakpointsLocked(inputs []BreakpointInput) error {
	if len(inputs) > maxBreakpoints {
		return errf("invalid-breakpoint", "At most %d breakpoints are allowed.", maxBreakpoints)
	}
	seen := map[string]bool{}
	list := make([]Breakpoint, 0, len(inputs))
	nextID := s.nextBP
	for _, in := range inputs {
		file := strings.TrimSpace(in.File)
		pkgPath := strings.TrimSpace(in.PkgPath)
		if file == "" || baseOf(file) != file || strings.Contains(file, "..") || strings.ContainsAny(file, "/\\") {
			return errf("invalid-breakpoint", "Invalid source file name.")
		}
		if in.Line < 1 || in.Line > 100000 {
			return errf("invalid-breakpoint", "Breakpoint line must be a positive line number.")
		}
		valid := false
		if pkgPath != "" {
			if !pkgPathRe.MatchString(pkgPath) {
				return errf("invalid-breakpoint", "Invalid package path.")
			}
			files, ok := s.sources[pkgPath]
			if !ok {
				return errf("invalid-breakpoint", "Package %s is not loaded in this session.", pkgPath)
			}
			text, ok := files[file]
			if !ok {
				return errf("invalid-breakpoint", "File %s is not loaded for package %s.", file, pkgPath)
			}
			if in.Line > lineCount(text) {
				return errf("invalid-breakpoint", "Line %d is outside %s (%d lines).", in.Line, file, lineCount(text))
			}
			valid = true
		} else {
			for _, files := range s.sources {
				if text, ok := files[file]; ok && in.Line <= lineCount(text) {
					valid = true
					break
				}
			}
			if !valid {
				return errf("invalid-breakpoint", "File %s is not loaded or line %d is outside it.", file, in.Line)
			}
		}
		if !valid {
			continue
		}
		key := pkgPath + "\x00" + file + "\x00" + fmt.Sprint(in.Line)
		if seen[key] {
			continue
		}
		seen[key] = true
		list = append(list, Breakpoint{ID: nextID, PkgPath: pkgPath, File: file, Line: in.Line})
		nextID++
	}
	s.breakpoints = list
	s.nextBP = nextID
	return nil
}

// Source returns a loaded source file. Files are looked up only in the
// session source map, never by joining a path.
func (s *Session) Source(pkgPath, file string) (SourceContent, error) {
	s.mu.Lock()
	s.lastActive = time.Now()
	pkgPath = strings.TrimSpace(pkgPath)
	file = strings.TrimSpace(file)
	pkgPathOK := pkgPathRe.MatchString(pkgPath)
	if !pkgPathOK {
		s.mu.Unlock()
		return SourceContent{}, errf("source-unavailable", "Source is not available for that package and file.")
	}
	if file == "" || baseOf(file) != file || strings.Contains(file, "..") || strings.ContainsAny(file, "/\\") {
		s.mu.Unlock()
		return SourceContent{}, errf("source-unavailable", "Source is not available for that file.")
	}
	files := s.sources[pkgPath]
	text, ok := files[file]
	s.mu.Unlock()
	if !ok {
		return SourceContent{}, errf("source-unavailable", "Source is not available for %s/%s.", pkgPath, file)
	}
	return SourceContent{
		PkgPath:   pkgPath,
		File:      file,
		Text:      text,
		LineCount: lineCount(text),
	}, nil
}

// Stop unwinds the VM safely and waits for it to stop. The second result is
// false when the VM did not stop before the timeout.
func (s *Session) Stop() (State, bool) {
	s.mu.Lock()
	s.lastActive = time.Now()
	if s.terminal {
		st := s.stateLocked()
		s.mu.Unlock()
		return st, true
	}
	s.stopRequested = true
	s.cond.Broadcast()
	s.mu.Unlock()

	timer := time.NewTimer(stopTimeout)
	defer timer.Stop()
	select {
	case <-s.done:
		s.mu.Lock()
		st := s.stateLocked()
		s.mu.Unlock()
		return st, true
	case <-timer.C:
		s.mu.Lock()
		st := s.stateLocked()
		s.mu.Unlock()
		return st, false
	}
}

// checkToken compares a caller token in constant time.
func (s *Session) checkToken(token string) bool {
	if len(token) == 0 || len(token) != len(s.token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.token)) == 1
}

func (s *Session) idleExpired(now time.Time, ttl time.Duration) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	// An actively running or starting VM is not idle. Its step limit or the
	// user's Stop ends it; a paused or finished session can expire.
	if s.status == StatusRunning || s.status == StatusStarting {
		return false
	}
	return ttl > 0 && now.Sub(s.lastActive) > ttl
}
