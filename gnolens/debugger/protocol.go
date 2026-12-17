package debugger

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

const protocolVersion = 1

type request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Token  string          `json:"token,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
}

type response struct {
	Ready    bool   `json:"ready,omitempty"`
	Protocol int    `json:"protocol,omitempty"`
	ID       string `json:"id,omitempty"`
	Result   any    `json:"result,omitempty"`
	Error    *Error `json:"error,omitempty"`
}

type createParams struct {
	PackageID   string            `json:"packageId"`
	Breakpoints []BreakpointInput `json:"breakpoints,omitempty"`
}

type sessionParams struct {
	SessionID string `json:"sessionId"`
}

type commandParams struct {
	SessionID string `json:"sessionId"`
	Action    string `json:"action"`
}

type breakpointsParams struct {
	SessionID   string            `json:"sessionId"`
	Breakpoints []BreakpointInput `json:"breakpoints"`
}

type sourceParams struct {
	SessionID string `json:"sessionId"`
	PkgPath   string `json:"pkgPath"`
	File      string `json:"file"`
}

// ServeDaemon runs the JSON-lines control protocol on in/out. One request line
// gets one response line. Requests run concurrently so a long continue wait in
// one session cannot block another session or a Pause request. The caller owns
// closing the manager after this returns.
func ServeDaemon(manager *Manager, in io.Reader, out io.Writer) error {
	enc := json.NewEncoder(out)
	var writeMu sync.Mutex
	write := func(resp response) {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = enc.Encode(resp)
	}
	write(response{Ready: true, Protocol: protocolVersion})

	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var handlers sync.WaitGroup
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var req request
		if err := json.Unmarshal(line, &req); err != nil {
			write(response{Error: errf("invalid-request", "Malformed JSON request.")})
			continue
		}
		if len(req.ID) > 128 || len(req.Token) > 256 {
			write(response{ID: req.ID, Error: errf("invalid-request", "Request fields are too long.")})
			continue
		}
		handlers.Add(1)
		go func(req request) {
			defer handlers.Done()
			result, derr := handleRequest(manager, req)
			resp := response{ID: req.ID}
			if derr != nil {
				if coded, ok := derr.(*Error); ok {
					resp.Error = coded
				} else {
					resp.Error = errf("internal", "Debugger request failed.")
				}
			} else {
				resp.Result = result
			}
			write(resp)
		}(req)
	}
	err := scanner.Err()
	handlers.Wait()
	if err != nil {
		return fmt.Errorf("read debugger request: %w", err)
	}
	return nil
}

func handleRequest(m *Manager, req request) (any, error) {
	switch req.Method {
	case "health":
		return map[string]any{"ok": true, "protocol": protocolVersion, "sessions": m.SessionCount()}, nil
	case "listPackages":
		pkgs, err := m.ListPackages()
		if err != nil {
			return nil, err
		}
		return map[string]any{"packages": pkgs}, nil
	case "create":
		var p createParams
		if err := decodeParams(req.Params, &p); err != nil {
			return nil, err
		}
		id, token, state, err := m.Create(p.PackageID, p.Breakpoints)
		if err != nil {
			return nil, err
		}
		return map[string]any{"sessionId": id, "token": token, "state": state}, nil
	case "state":
		var p sessionParams
		if err := decodeParams(req.Params, &p); err != nil {
			return nil, err
		}
		return m.State(p.SessionID, req.Token)
	case "command":
		var p commandParams
		if err := decodeParams(req.Params, &p); err != nil {
			return nil, err
		}
		return m.Command(p.SessionID, req.Token, p.Action)
	case "setBreakpoints":
		var p breakpointsParams
		if err := decodeParams(req.Params, &p); err != nil {
			return nil, err
		}
		return m.SetBreakpoints(p.SessionID, req.Token, p.Breakpoints)
	case "source":
		var p sourceParams
		if err := decodeParams(req.Params, &p); err != nil {
			return nil, err
		}
		return m.Source(p.SessionID, req.Token, p.PkgPath, p.File)
	case "stop":
		var p sessionParams
		if err := decodeParams(req.Params, &p); err != nil {
			return nil, err
		}
		if err := m.Delete(p.SessionID, req.Token); err != nil {
			return nil, err
		}
		return map[string]any{"stopped": true}, nil
	default:
		return nil, errf("invalid-method", "Unknown debugger method.")
	}
}

func decodeParams(raw json.RawMessage, into any) error {
	if len(raw) == 0 {
		return errf("invalid-request", "Missing request parameters.")
	}
	if err := json.Unmarshal(raw, into); err != nil {
		return errf("invalid-request", "Malformed request parameters.")
	}
	return nil
}

// ErrDaemonClosed is returned by tests when stdin/stdout plumbing closes.
var ErrDaemonClosed = errors.New("debugger daemon closed")
