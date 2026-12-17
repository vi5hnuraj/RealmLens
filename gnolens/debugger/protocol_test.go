package debugger

import (
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"
)

type wireResponse struct {
	Ready    bool            `json:"ready"`
	Protocol int             `json:"protocol"`
	ID       string          `json:"id"`
	Result   json.RawMessage `json:"result"`
	Error    *Error          `json:"error"`
}

type protoHarness struct {
	t      *testing.T
	mgr    *Manager
	inW    *io.PipeWriter
	outR   *io.PipeReader
	enc    *json.Encoder
	dec    *json.Decoder
	doneCh chan error
}

func newProtoHarness(t *testing.T, opts ManagerOptions) *protoHarness {
	t.Helper()
	mgr := newTestManager(t, opts)
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	h := &protoHarness{
		t:      t,
		mgr:    mgr,
		inW:    inW,
		outR:   outR,
		enc:    json.NewEncoder(inW),
		dec:    json.NewDecoder(outR),
		doneCh: make(chan error, 1),
	}
	go func() {
		err := ServeDaemon(mgr, inR, outW)
		_ = outW.Close()
		h.doneCh <- err
	}()
	var ready wireResponse
	if err := h.dec.Decode(&ready); err != nil {
		t.Fatalf("read ready line: %v", err)
	}
	if !ready.Ready || ready.Protocol != protocolVersion {
		t.Fatalf("ready line = %#v", ready)
	}
	t.Cleanup(func() {
		_ = inW.Close()
		select {
		case <-h.doneCh:
		case <-time.After(3 * time.Second):
			t.Error("daemon did not exit after stdin close")
		}
		_ = outR.Close()
	})
	return h
}

func (h *protoHarness) callRaw(line string) wireResponse {
	h.t.Helper()
	if _, err := h.inW.Write([]byte(line + "\n")); err != nil {
		h.t.Fatalf("write request: %v", err)
	}
	var resp wireResponse
	if err := h.dec.Decode(&resp); err != nil {
		h.t.Fatalf("read response: %v", err)
	}
	return resp
}

func (h *protoHarness) call(id, method, token string, params any) wireResponse {
	h.t.Helper()
	var raw json.RawMessage
	if params != nil {
		body, err := json.Marshal(params)
		if err != nil {
			h.t.Fatal(err)
		}
		raw = body
	}
	req := request{ID: id, Method: method, Token: token, Params: raw}
	line, err := json.Marshal(req)
	if err != nil {
		h.t.Fatal(err)
	}
	resp := h.callRaw(string(line))
	if resp.ID != id {
		h.t.Fatalf("response id = %q, want %q", resp.ID, id)
	}
	return resp
}

func expectError(t *testing.T, resp wireResponse, code string) {
	t.Helper()
	if resp.Error == nil {
		t.Fatalf("expected error %s, got result %s", code, resp.Result)
	}
	if resp.Error.Code != code {
		t.Fatalf("error code = %s (%s), want %s", resp.Error.Code, resp.Error.Message, code)
	}
}

func TestProtocolCreateControlSourceStop(t *testing.T) {
	h := newProtoHarness(t, ManagerOptions{MaxSteps: 50})
	if resp := h.call("h", "health", "", nil); resp.Error != nil {
		t.Fatalf("health: %v", resp.Error)
	}
	resp := h.call("p", "listPackages", "", nil)
	if resp.Error != nil {
		t.Fatalf("listPackages: %v", resp.Error)
	}
	var list struct {
		Packages []PackageInfo `json:"packages"`
	}
	if err := json.Unmarshal(resp.Result, &list); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, p := range list.Packages {
		if p.ID == "debugstep" {
			found = true
		}
	}
	if !found {
		t.Fatalf("debugstep missing from package list: %#v", list.Packages)
	}

	line := markerLine(t, "debugstep", "main.gno", "func add(a, b int) int {")
	resp = h.call("c", "create", "", map[string]any{
		"packageId": "debugstep",
		"breakpoints": []BreakpointInput{
			{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: line},
		},
	})
	if resp.Error != nil {
		t.Fatalf("create: %v %s", resp.Error, resp.Error.Message)
	}
	var created struct {
		SessionID string `json:"sessionId"`
		Token     string `json:"token"`
		State     State  `json:"state"`
	}
	if err := json.Unmarshal(resp.Result, &created); err != nil {
		t.Fatal(err)
	}
	if created.SessionID == "" || created.Token == "" || created.State.Status != StatusPaused {
		t.Fatalf("created = %#v", created)
	}
	if len(created.State.Breakpoints) != 1 {
		t.Fatalf("created breakpoints = %#v", created.State.Breakpoints)
	}

	// Session methods require the token. State and source without or with a
	// wrong token fail; no token is echoed back in a state response.
	var state State
	resp = h.call("s1", "state", "", map[string]any{"sessionId": created.SessionID})
	expectError(t, resp, "unauthorized")
	resp = h.call("s2", "state", "wrong", map[string]any{"sessionId": created.SessionID})
	expectError(t, resp, "unauthorized")
	resp = h.call("s3", "state", created.Token, map[string]any{"sessionId": created.SessionID})
	if resp.Error != nil {
		t.Fatalf("state: %v", resp.Error)
	}
	if err := json.Unmarshal(resp.Result, &state); err != nil {
		t.Fatal(err)
	}
	if state.Status != StatusPaused || state.Location.File != "main.gno" {
		t.Fatalf("state = %#v", state)
	}
	if strings.Contains(string(resp.Result), created.Token) {
		t.Fatal("state response must not include the session token")
	}

	resp = h.call("cmd", "command", created.Token, map[string]any{"sessionId": created.SessionID, "action": "stepOver"})
	if resp.Error != nil {
		t.Fatalf("command: %v", resp.Error)
	}

	resp = h.call("bp", "setBreakpoints", created.Token, map[string]any{
		"sessionId": created.SessionID,
		"breakpoints": []BreakpointInput{
			{PkgPath: "gno.land/r/demo/debugstep", File: "main.gno", Line: line},
		},
	})
	if resp.Error != nil {
		t.Fatalf("setBreakpoints: %v", resp.Error)
	}

	resp = h.call("src", "source", created.Token, map[string]any{
		"sessionId": created.SessionID, "pkgPath": "gno.land/r/demo/debugstep", "file": "main.gno",
	})
	if resp.Error != nil {
		t.Fatalf("source: %v", resp.Error)
	}
	var src SourceContent
	if err := json.Unmarshal(resp.Result, &src); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(src.Text, "func add") || src.LineCount == 0 {
		t.Fatalf("source = %#v", src)
	}
	resp = h.call("srcbad", "source", created.Token, map[string]any{
		"sessionId": created.SessionID, "pkgPath": "gno.land/r/demo/debugstep", "file": "../main.gno",
	})
	expectError(t, resp, "source-unavailable")

	resp = h.call("stop", "stop", created.Token, map[string]any{"sessionId": created.SessionID})
	if resp.Error != nil {
		t.Fatalf("stop: %v", resp.Error)
	}
	resp = h.call("gone", "state", created.Token, map[string]any{"sessionId": created.SessionID})
	expectError(t, resp, "invalid-session")
}

func TestProtocolRejectsMalformedAndUnknownRequests(t *testing.T) {
	h := newProtoHarness(t, ManagerOptions{})
	expectError(t, h.callRaw("{not json"), "invalid-request")
	expectError(t, h.call("m", "nope", "", nil), "invalid-method")
	expectError(t, h.call("q", "create", "", nil), "invalid-request")
	expectError(t, h.call("q2", "create", "", map[string]any{"packageId": "../x"}), "invalid-package")
	expectError(t, h.call("q3", "command", "", map[string]any{"sessionId": "00000000000000000000000000000000", "action": "continue"}), "invalid-session")

	// Create and try invalid state transitions and malformed breakpoints.
	resp := h.call("c", "create", "", map[string]any{"packageId": "debugpanic"})
	if resp.Error != nil {
		t.Fatalf("create: %v", resp.Error)
	}
	var created struct {
		SessionID string `json:"sessionId"`
		Token     string `json:"token"`
	}
	if err := json.Unmarshal(resp.Result, &created); err != nil {
		t.Fatal(err)
	}
	expectError(t, h.call("b", "setBreakpoints", created.Token, map[string]any{
		"sessionId": created.SessionID,
		"breakpoints": []BreakpointInput{
			{PkgPath: "gno.land/r/demo/debugpanic", File: "main.gno", Line: 999},
		},
	}), "invalid-breakpoint")
	expectError(t, h.call("a", "command", created.Token, map[string]any{"sessionId": created.SessionID, "action": "teleport"}), "invalid-state")

	// Run to failure; stepping a failed session is rejected.
	resp = h.call("run", "command", created.Token, map[string]any{"sessionId": created.SessionID, "action": "continue"})
	if resp.Error != nil {
		t.Fatalf("continue: %v", resp.Error)
	}
	expectError(t, h.call("after", "command", created.Token, map[string]any{"sessionId": created.SessionID, "action": "stepInto"}), "invalid-state")
}
