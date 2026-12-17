package debugger

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/realmlens/gnolens/trace"
)

func testRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", "testdata"))
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func newTestManager(t *testing.T, opts ManagerOptions) *Manager {
	t.Helper()
	m, err := NewManagerWithOptions(testRoot(t), opts)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}
	t.Cleanup(m.Close)
	return m
}

func markerLine(t *testing.T, pkgDir, file, marker string) int {
	t.Helper()
	body, err := os.ReadFile(filepath.Join(testRoot(t), pkgDir, file))
	if err != nil {
		t.Fatalf("read fixture source: %v", err)
	}
	for i, line := range strings.Split(string(body), "\n") {
		if strings.Contains(line, marker) {
			return i + 1
		}
	}
	t.Fatalf("marker %q not found in %s/%s", marker, pkgDir, file)
	return 0
}

func createSession(t *testing.T, m *Manager, pkg string, bps ...BreakpointInput) (string, string, State) {
	t.Helper()
	id, token, state, err := m.Create(pkg, bps)
	if err != nil {
		t.Fatalf("create %s: %v", pkg, err)
	}
	return id, token, state
}

func command(t *testing.T, m *Manager, id, token, action string) State {
	t.Helper()
	state, err := m.Command(id, token, action)
	if err != nil {
		t.Fatalf("command %s: %v", action, err)
	}
	return state
}

func variable(t *testing.T, frame Frame, name string) trace.Value {
	t.Helper()
	v, ok := frame.Variables[name]
	if !ok {
		keys := make([]string, 0, len(frame.Variables))
		for k := range frame.Variables {
			keys = append(keys, k)
		}
		t.Fatalf("variable %q not found; have %v", name, keys)
	}
	return v
}

func scalarIs(t *testing.T, v trace.Value, want string) {
	t.Helper()
	if v.Kind != "scalar" || v.Text != want {
		t.Fatalf("value = kind %q text %q (type %q note %q), want scalar %q", v.Kind, v.Text, v.Type, v.Note, want)
	}
}

func TestSessionEntryBreakpointStepIntoOverOut(t *testing.T) {
	m := newTestManager(t, ManagerOptions{})
	root := testRoot(t)
	_ = root
	addLine := markerLine(t, "debugstep", "main.gno", "func add(a, b int) int {")
	sumInAdd := markerLine(t, "debugstep", "main.gno", "sum := a + b")
	returnInAdd := markerLine(t, "debugstep", "main.gno", "return sum")
	callLine := markerLine(t, "debugstep", "main.gno", "sum := add(x, y)")
	afterCall := markerLine(t, "debugstep", "main.gno", "p := Pair{A: sum")

	id, token, st := createSession(t, m, "debugstep",
		BreakpointInput{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: callLine})
	if st.Status != StatusPaused || st.Reason != "entry" {
		t.Fatalf("initial state = %s/%s, want paused/entry", st.Status, st.Reason)
	}
	if !st.Location.Available || st.Location.File != "main.gno" || st.Location.Line == 0 {
		t.Fatalf("initial location invalid: %#v", st.Location)
	}
	if len(st.Frames) == 0 || st.Frames[0].Function != "main" {
		t.Fatalf("initial frames = %#v", st.Frames)
	}
	if len(st.Breakpoints) != 1 || st.Breakpoints[0].Line != callLine {
		t.Fatalf("breakpoints = %#v", st.Breakpoints)
	}

	st = command(t, m, id, token, "continue")
	if st.Status != StatusPaused || st.Reason != "breakpoint" {
		t.Fatalf("after continue = %s/%s, want paused/breakpoint, loc=%#v", st.Status, st.Reason, st.Location)
	}
	if st.Location.Line != callLine {
		t.Fatalf("breakpoint line = %d, want %d", st.Location.Line, callLine)
	}
	if len(st.Frames) != 1 || st.Frames[0].Function != "main" {
		t.Fatalf("frames at breakpoint = %#v", st.Frames)
	}
	scalarIs(t, variable(t, st.Frames[0], "x"), "3")
	scalarIs(t, variable(t, st.Frames[0], "y"), "4")
	fn := variable(t, st.Frames[0], "fn")
	if fn.Kind != "unavailable" || !strings.Contains(fn.Note, "function value") {
		t.Fatalf("function value local = %#v, want unavailable note", fn)
	}

	// Step Into enters the real nested function frame.
	st = command(t, m, id, token, "stepInto")
	if st.Status != StatusPaused || st.Reason != "step" {
		t.Fatalf("after stepInto = %s/%s", st.Status, st.Reason)
	}
	if len(st.Frames) != 2 {
		t.Fatalf("frames after stepInto = %d (%v), want 2", len(st.Frames), frameNames(st.Frames))
	}
	if st.Frames[0].Function != "add" || st.Frames[1].Function != "main" {
		t.Fatalf("frames = %v, want add then main", frameNames(st.Frames))
	}
	if st.Location.File != "main.gno" || st.Location.Line < addLine || st.Location.Line > returnInAdd {
		t.Fatalf("stepInto location = %#v, want inside add lines %d..%d", st.Location, addLine, returnInAdd)
	}
	scalarIs(t, variable(t, st.Frames[0], "a"), "3")
	scalarIs(t, variable(t, st.Frames[0], "b"), "4")
	// Caller frame selection info is available for the nested call.
	if st.Frames[1].CallLine != callLine || st.Frames[1].CallFile != "main.gno" {
		t.Fatalf("caller frame call site = %s:%d, want main.gno:%d", st.Frames[1].CallFile, st.Frames[1].CallLine, callLine)
	}
	if _, ok := st.Frames[1].Variables["x"]; !ok {
		t.Fatalf("caller frame locals missing x: %#v", st.Frames[1].Variables)
	}

	// Step Over in add stays in add and advances to the next source line.
	// Gno's first pause inside a called function can be the declaration line;
	// step over until the return line without leaving add.
	advanced := false
	for i := 0; i < 4 && st.Location.Line != returnInAdd; i++ {
		before := st.Location.Line
		st = command(t, m, id, token, "stepOver")
		if st.Status != StatusPaused || st.Reason != "step" {
			t.Fatalf("after stepOver = %s/%s", st.Status, st.Reason)
		}
		if len(st.Frames) != 2 || st.Frames[0].Function != "add" {
			t.Fatalf("stepOver left add unexpectedly: %v", frameNames(st.Frames))
		}
		if st.Location.Line <= before {
			t.Fatalf("stepOver did not advance: %d -> %d", before, st.Location.Line)
		}
		advanced = true
	}
	if !advanced || st.Location.Line != returnInAdd {
		t.Fatalf("after stepOver in add location = %#v, want line %d", st.Location, returnInAdd)
	}
	scalarIs(t, variable(t, st.Frames[0], "sum"), "7")

	// Remove the breakpoint so Step Out reports the step reason, then return
	// to the caller and clear the nested frame.
	if _, err := m.SetBreakpoints(id, token, nil); err != nil {
		t.Fatalf("clear breakpoints before stepOut: %v", err)
	}
	st = command(t, m, id, token, "stepOut")
	if st.Status != StatusPaused || st.Reason != "step" {
		t.Fatalf("after stepOut = %s/%s loc=%#v", st.Status, st.Reason, st.Location)
	}
	if len(st.Frames) != 1 || st.Frames[0].Function != "main" {
		t.Fatalf("frames after stepOut = %v, want main only", frameNames(st.Frames))
	}
	if st.Location.Line < callLine || st.Location.Line > afterCall {
		t.Fatalf("after stepOut line = %d, want in %d..%d (loc=%#v)", st.Location.Line, callLine, afterCall, st.Location)
	}
	// Step Out may land on the call line before the assignment completes.
	// One Step Over must reach the next line with sum assigned.
	if st.Location.Line != afterCall {
		st = command(t, m, id, token, "stepOver")
		if st.Status != StatusPaused || st.Location.Line != afterCall {
			t.Fatalf("stepOver after stepOut = %s loc=%#v, want paused at %d", st.Status, st.Location, afterCall)
		}
	}
	scalarIs(t, variable(t, st.Frames[0], "sum"), "7")
	// Unsupported value remains explicit, and the pending breakpoint removal
	// is validated separately below.
	_ = sumInAdd
}

func frameNames(frames []Frame) []string {
	out := make([]string, len(frames))
	for i, f := range frames {
		out[i] = f.Function
	}
	return out
}

func TestBreakpointLoopRemoveAndFinish(t *testing.T) {
	m := newTestManager(t, ManagerOptions{})
	loopLine := markerLine(t, "debugstep", "main.gno", "Total += list[i]")
	printLine := markerLine(t, "debugstep", "main.gno", "println(\"sum\"")
	id, token, _ := createSession(t, m, "debugstep",
		BreakpointInput{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: loopLine})

	st := command(t, m, id, token, "continue")
	if st.Status != StatusPaused || st.Reason != "breakpoint" || st.Location.Line != loopLine {
		t.Fatalf("loop breakpoint = %s/%s line %d, want paused/breakpoint line %d", st.Status, st.Reason, st.Location.Line, loopLine)
	}
	if len(st.Frames) == 0 || st.Frames[0].Function != "main" {
		t.Fatalf("unexpected frames: %v", frameNames(st.Frames))
	}
	if st.Frames[0].Variables["i"].Text != "0" {
		t.Fatalf("first loop variables = %#v (loc %#v frames %#v)", st.Frames[0].Variables, st.Location, st.Frames)
	}

	// Remove all breakpoints. Continuing must run to the end, not stop again
	// on the second loop iteration.
	st, err := m.SetBreakpoints(id, token, nil)
	if err != nil {
		t.Fatalf("clear breakpoints: %v", err)
	}
	if len(st.Breakpoints) != 0 {
		t.Fatalf("breakpoints after clear = %#v", st.Breakpoints)
	}
	st = command(t, m, id, token, "continue")
	if st.Status != StatusFinished || st.Reason != "completed" {
		t.Fatalf("after clear+continue = %s/%s err=%q, want finished/completed", st.Status, st.Reason, st.Error)
	}
	if len(st.Logs) == 0 || !strings.Contains(strings.Join(st.Logs, "\n"), "sum 7 ok") {
		t.Fatalf("captured VM logs = %v, want println output", st.Logs)
	}
	_ = printLine
}

func TestPanicAndExecutionError(t *testing.T) {
	m := newTestManager(t, ManagerOptions{})
	id, token, _ := createSession(t, m, "debugpanic")
	st := command(t, m, id, token, "continue")
	if st.Status != StatusFailed || st.Reason != "panic" {
		t.Fatalf("panic state = %s/%s err=%q, want failed/panic", st.Status, st.Reason, st.Error)
	}
	if !strings.Contains(st.Error, "debug boom") {
		t.Fatalf("panic error = %q, want debug boom", st.Error)
	}
	if !strings.Contains(strings.Join(st.Logs, "\n"), "before panic 7") {
		t.Fatalf("panic logs = %v, want before panic output", st.Logs)
	}
	if len(st.Frames) == 0 {
		t.Fatalf("panic state lost frames: %#v", st.Frames)
	}

	// A real Gno execution error is reported with the VM's error text.
	id2, token2, _ := createSession(t, m, "execerror")
	st2 := command(t, m, id2, token2, "continue")
	if st2.Status != StatusFailed || !strings.Contains(st2.Error, "slice index out of bounds") {
		t.Fatalf("execerror state = %s error=%q", st2.Status, st2.Error)
	}
}

func TestPauseAndStopEndlessLoop(t *testing.T) {
	before := runtime.NumGoroutine()
	m := newTestManager(t, ManagerOptions{})
	id, token, _ := createSession(t, m, "debugloop")
	st := command(t, m, id, token, "continue")
	if st.Status != StatusRunning {
		// A very fast machine may hit the step limit or pause quickly; accept
		// paused/running but not an unexpected failure.
		if st.Status != StatusPaused && st.Status != StatusFailed {
			t.Fatalf("run loop state = %s/%s err=%q", st.Status, st.Reason, st.Error)
		}
	}
	st = command(t, m, id, token, "pause")
	if st.Status != StatusPaused || st.Reason != "pause" {
		t.Fatalf("after pause = %s/%s err=%q", st.Status, st.Reason, st.Error)
	}
	if len(st.Frames) == 0 || st.Frames[0].Function != "main" {
		t.Fatalf("paused loop frames = %v", frameNames(st.Frames))
	}
	// Resume and then Stop while running.
	_, err := m.Command(id, token, "continue")
	if err != nil {
		t.Fatalf("continue after pause: %v", err)
	}
	if err := m.Delete(id, token); err != nil {
		t.Fatalf("delete running session: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for runtime.NumGoroutine() > before+1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if runtime.NumGoroutine() > before+3 {
		t.Fatalf("goroutines grew from %d to %d after stop", before, runtime.NumGoroutine())
	}
}

func TestStepLimitAndIdleCleanup(t *testing.T) {
	m := newTestManager(t, ManagerOptions{MaxSteps: 5000, IdleTTL: 120 * time.Millisecond, SweepInterval: 20 * time.Millisecond})
	id, token, _ := createSession(t, m, "debugloop")
	st := command(t, m, id, token, "continue")
	deadline := time.Now().Add(5 * time.Second)
	for st.Status == StatusRunning && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		st, _ = m.State(id, token)
	}
	if st.Status != StatusFailed || st.Reason != "limit" || !strings.Contains(st.Error, "step limit") {
		t.Fatalf("limit state = %s/%s err=%q, want failed/limit", st.Status, st.Reason, st.Error)
	}
	if err := m.Delete(id, token); err != nil {
		t.Fatalf("delete failed session: %v", err)
	}
	if m.SessionCount() != 0 {
		t.Fatalf("session count after delete = %d", m.SessionCount())
	}

	// Idle janitor removes a paused session and stops its VM goroutine.
	// Do not poll State here: a State request is activity and refreshes TTL.
	id2, token2, _ := createSession(t, m, "debugstep")
	time.Sleep(350 * time.Millisecond)
	if _, err := m.State(id2, token2); err == nil {
		t.Fatal("idle session was not removed by janitor")
	} else if coded, ok := err.(*Error); !ok || coded.Code != "invalid-session" {
		t.Fatalf("idle session error = %v, want invalid-session", err)
	}
	if m.SessionCount() != 0 {
		t.Fatalf("session count after idle cleanup = %d", m.SessionCount())
	}
}

func TestMultipleSessionsAreIndependent(t *testing.T) {
	m := newTestManager(t, ManagerOptions{})
	addLine := markerLine(t, "debugstep", "main.gno", "sum := a + b")
	idA, tokA, stA := createSession(t, m, "debugstep",
		BreakpointInput{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: addLine})
	idB, tokB, _ := createSession(t, m, "debugstep")
	if idA == idB || tokA == tokB {
		t.Fatal("sessions must have independent ids and tokens")
	}
	// Stepping/continuing one session must not move the other.
	stA = command(t, m, idA, tokA, "continue")
	if stA.Status != StatusPaused || stA.Reason != "breakpoint" {
		t.Fatalf("session A = %s/%s", stA.Status, stA.Reason)
	}
	stB, err := m.State(idB, tokB)
	if err != nil {
		t.Fatalf("state B: %v", err)
	}
	if stB.Reason != "entry" || stB.Revision != 1 {
		t.Fatalf("session B changed by session A: %s rev %d", stB.Reason, stB.Revision)
	}
	if _, err := m.State(idB, tokA); err == nil {
		t.Fatal("session A token must not read session B")
	} else if coded := err.(*Error); coded.Code != "unauthorized" {
		t.Fatalf("wrong token code = %s, want unauthorized", coded.Code)
	}
	if err := m.Delete(idA, tokA); err != nil {
		t.Fatalf("delete A: %v", err)
	}
	// B is still usable after A is stopped.
	stB = command(t, m, idB, tokB, "stepOver")
	if stB.Status != StatusPaused {
		t.Fatalf("session B after A stop = %s/%s", stB.Status, stB.Reason)
	}
	if _, err := m.State(idB, tokB); err != nil {
		t.Fatalf("session B state after A delete: %v", err)
	}
}

func TestInvalidSessionsTokensAndInputs(t *testing.T) {
	m := newTestManager(t, ManagerOptions{MaxSessions: 2})
	if _, _, _, err := m.Create("../debugstep", nil); err == nil || !strings.Contains(err.Error(), "valid package id") {
		t.Fatalf("bad package id error = %v", err)
	}
	if _, _, _, err := m.Create("missingpkg", nil); err == nil {
		t.Fatal("unknown package must fail")
	}

	id, token, _ := createSession(t, m, "debugstep")
	id2, token2, _ := createSession(t, m, "debugpanic")
	if _, _, _, err := m.Create("debugstep", nil); err == nil {
		t.Fatal("session limit must reject a third session")
	} else if coded := err.(*Error); coded.Code != "too-many-sessions" {
		t.Fatalf("limit code = %s", coded.Code)
	}

	for _, tc := range []struct {
		id    string
		token string
		code  string
	}{
		{"not-a-session", "", "invalid-session"},
		{"00000000000000000000000000000000", "", "invalid-session"},
		{id, "", "unauthorized"},
		{id, token2, "unauthorized"},
		{id, token + "x", "unauthorized"},
	} {
		if _, err := m.State(tc.id, tc.token); err == nil {
			t.Fatalf("state %q/%q succeeded, want %s", tc.id, tc.token, tc.code)
		} else if coded, ok := err.(*Error); !ok || coded.Code != tc.code {
			t.Fatalf("state %q error = %v, want %s", tc.id, err, tc.code)
		}
	}

	// Bad breakpoints are rejected without changing the current set.
	for _, bp := range []BreakpointInput{
		{PkgPath: "gno.land/r/demo/debugstep", File: "../main.gno", Line: 3},
		{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: 0},
		{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: 9999},
		{PkgPath: "gno.land/r/demo/nope", File: "main.gno", Line: 3},
		{File: "missing.gno", Line: 1},
	} {
		if _, err := m.SetBreakpoints(id, token, []BreakpointInput{bp}); err == nil {
			t.Fatalf("breakpoint %#v succeeded", bp)
		} else if coded := err.(*Error); coded.Code != "invalid-breakpoint" {
			t.Fatalf("breakpoint %#v code = %s", bp, coded.Code)
		}
	}

	// Source lookup accepts only loaded package files.
	if _, err := m.Source(id, token, "gno.land/r/demo/debugstep", "main.gno"); err != nil {
		t.Fatalf("valid source: %v", err)
	}
	for _, tc := range [][2]string{
		{"gno.land/r/demo/debugstep", "../main.gno"},
		{"gno.land/r/demo/nope", "main.gno"},
		{"gno.land/r/demo/debugstep", "secret.txt"},
		{"../etc", "passwd"},
	} {
		if _, err := m.Source(id, token, tc[0], tc[1]); err == nil {
			t.Fatalf("source %v succeeded", tc)
		} else if coded := err.(*Error); coded.Code != "source-unavailable" {
			t.Fatalf("source %v code = %s", tc, coded.Code)
		}
	}

	// Commands require a paused session and valid actions.
	if _, err := m.Command(id, token, "explode"); err == nil {
		t.Fatal("unknown command must fail")
	}
	if err := m.Delete(id, token2); err == nil {
		t.Fatal("delete with wrong token must fail")
	}
	if _, err := m.State(id, token); err != nil {
		t.Fatalf("failed delete must not remove session: %v", err)
	}
	if err := m.Delete(id, token); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if err := m.Delete(id2, token2); err != nil {
		t.Fatalf("delete2: %v", err)
	}
}

func TestFrameLocalsAndDependencySource(t *testing.T) {
	m := newTestManager(t, ManagerOptions{})
	printLine := markerLine(t, "debugstep", "main.gno", "println(\"sum\"")
	id, token, _ := createSession(t, m, "debugstep",
		BreakpointInput{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: printLine})
	st := command(t, m, id, token, "continue")
	if st.Status != StatusPaused || st.Reason != "breakpoint" || st.Location.Line != printLine {
		t.Fatalf("print breakpoint = %s/%s line %d", st.Status, st.Reason, st.Location.Line)
	}
	top := st.Frames[0]
	pair := variable(t, top, "p")
	if pair.Kind != "struct" || len(pair.Children) != 2 {
		t.Fatalf("p = %#v, want struct with two fields", pair)
	}
	if pair.Children[0].Key != "A" || pair.Children[0].Text != "7" {
		t.Fatalf("p.A = %#v, want 7", pair.Children[0])
	}
	list := variable(t, top, "list")
	if list.Kind != "slice" || len(list.Children) != 3 || list.Children[2].Text != "3" {
		t.Fatalf("list = %#v, want 3 values", list)
	}
	values := variable(t, top, "values")
	if values.Kind != "map" || len(values.Children) != 2 {
		t.Fatalf("values = %#v, want 2 map entries", values)
	}
	// Total is a package global, not a local; it must not be invented.
	if _, ok := top.Variables["Total"]; ok {
		t.Fatalf("package global Total must not appear as a local: %#v", top.Variables)
	}
	if st.Steps == 0 {
		t.Fatal("expected non-zero debugger checkpoints")
	}

	// Dependency imports resolve from the same safe catalog.
	mid, mtok, mst := createSession(t, m, "multipkg", BreakpointInput{PkgPath: "gno.land/p/demo/rlmath", File: "main.gno", Line: markerLine(t, "rlmath", "main.gno", "return n * 2")})
	if mst.Status != StatusPaused || len(mst.Files) < 2 {
		t.Fatalf("multipkg state files=%d status=%s", len(mst.Files), mst.Status)
	}
	mst = command(t, m, mid, mtok, "continue")
	if mst.Status != StatusPaused || mst.Reason != "breakpoint" {
		t.Fatalf("dependency breakpoint = %s/%s loc=%#v", mst.Status, mst.Reason, mst.Location)
	}
	if mst.Location.PkgPath != "gno.land/p/demo/rlmath" || mst.Frames[0].Function != "Double" {
		t.Fatalf("dependency frame = %#v / top %v", mst.Location, frameNames(mst.Frames))
	}
	if _, err := m.Source(mid, mtok, "gno.land/p/demo/rlmath", "main.gno"); err != nil {
		t.Fatalf("dependency source: %v", err)
	}
}

func TestConcurrentRequestsDoNotRaceOrBlock(t *testing.T) {
	m := newTestManager(t, ManagerOptions{})
	id, token, _ := createSession(t, m, "debugloop")
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = m.Command(id, token, "continue")
	}()
	time.Sleep(30 * time.Millisecond)
	// Concurrent state reads, breakpoint updates and a pause must not race.
	for i := 0; i < 5; i++ {
		go func() { _, _ = m.State(id, token) }()
		go func() {
			_, _ = m.SetBreakpoints(id, token, []BreakpointInput{{PkgPath: "gno.land/r/demo/debugloop", File: "main.gno", Line: 3}})
		}()
	}
	st := command(t, m, id, token, "pause")
	if st.Status == StatusPaused && !strings.Contains(st.Reason, "pause") && st.Reason != "breakpoint" {
		t.Fatalf("unexpected pause reason %q", st.Reason)
	}
	if _, err := m.State(id, token); err != nil {
		t.Fatalf("state error: %v", err)
	}
	if err := m.Delete(id, token); err != nil {
		t.Fatalf("delete: %v", err)
	}
	<-done
}
