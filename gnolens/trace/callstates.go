package trace

import (
	"encoding/json"
	"fmt"
	"os"
)

// CallStateSnapshot is the package-level state of every traced package at one
// call boundary (a function entry or exit seen in the VM frame stack).
//
// The snapshot is a real store read at the moment the debugger paused, so a
// grouping built from these snapshots describes measured states, not guesses.
// Packages maps a package path to the same name -> text state a StateDiff
// uses.
type CallStateSnapshot struct {
	Instruction uint64                       `json:"instruction"`
	Seq         int                          `json:"seq"`
	Kind        string                       `json:"kind"` // "baseline", "enter" or "exit"
	Depth       int                          `json:"depth"`
	Function    string                       `json:"function,omitempty"`
	Realm       string                       `json:"realm,omitempty"`
	File        string                       `json:"file,omitempty"`
	Line        uint64                       `json:"line,omitempty"`
	Packages    map[string]map[string]string `json:"packages"`
}

// CallStatesFile is the on-disk form of the call-boundary snapshots.
type CallStatesFile struct {
	Snapshots []CallStateSnapshot `json:"snapshots"`
	Truncated bool                `json:"truncated,omitempty"`
	Note      string              `json:"note,omitempty"`
}

// CallStatesFileName names the call-boundary state file:
//
//	{tx}_{instruction}_{program}_callstates.json
func CallStatesFileName(tx string, instruction uint8, program string) string {
	return fmt.Sprintf("%s_%d_%s_callstates.json", tx, instruction, program)
}

// SaveCallStates writes the snapshots as indented JSON to one file.
func SaveCallStates(doc CallStatesFile, path string) error {
	if doc.Snapshots == nil {
		doc.Snapshots = []CallStateSnapshot{}
	}
	body, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal call states: %w", err)
	}
	return os.WriteFile(path, body, 0o644)
}

// LoadCallStates reads one call-state file from disk.
func LoadCallStates(path string) (CallStatesFile, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return CallStatesFile{}, err
	}
	var doc CallStatesFile
	if err := json.Unmarshal(body, &doc); err != nil {
		return CallStatesFile{}, fmt.Errorf("decode call states %s: %w", path, err)
	}
	return doc, nil
}
