package trace

import (
	"encoding/json"
	"fmt"
	"os"
)

// CallEvent is one function entry or exit seen in the live VM frame stack.
//
// The tracer reads Machine.Frames at every pause. When the stack grows, a
// function was entered; when it shrinks, a function returned. The event keeps
// the caller and the callee, so a nested call, a cross-realm boundary and the
// execution order are all recorded without any realm event.
//
// This record is local. A Gno RPC node returns transaction metadata only; it
// has no frame stack, and gnolens never claims that it does.
type CallEvent struct {
	Instruction uint64 `json:"instruction"`
	// Seq is the position in the call record, starting at 0.
	Seq  int    `json:"seq"`
	Kind string `json:"kind"` // "enter" or "exit"
	// Depth is the frame depth after the event, 0 for the outermost frame.
	Depth      int    `json:"depth"`
	Function   string `json:"function"`
	Realm      string `json:"realm,omitempty"`
	File       string `json:"file,omitempty"`
	Line       uint64 `json:"line,omitempty"`
	CallerFunc string `json:"callerFunction,omitempty"`
	CallerFile string `json:"callerFile,omitempty"`
	CallerLine uint64 `json:"callerLine,omitempty"`
	// Native marks a standard-library function with no Gno source.
	Native bool `json:"native,omitempty"`
	// CrossRealm is true when the callee package differs from the caller's.
	CrossRealm bool `json:"crossRealm,omitempty"`
}

// CallFileName names the call record:
//
//	{tx}_{instruction}_{program}_calls.json
func CallFileName(tx string, instruction uint8, program string) string {
	return fmt.Sprintf("%s_%d_%s_calls.json", tx, instruction, program)
}

// SaveCalls writes the call events as indented JSON to one file.
func SaveCalls(events []CallEvent, path string) error {
	if events == nil {
		events = []CallEvent{}
	}
	body, err := json.MarshalIndent(events, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal calls: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}

// LoadCalls reads one call record from disk.
func LoadCalls(path string) ([]CallEvent, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var events []CallEvent
	if err := json.Unmarshal(body, &events); err != nil {
		return nil, fmt.Errorf("decode calls %s: %w", path, err)
	}
	return events, nil
}
