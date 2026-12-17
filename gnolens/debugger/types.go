// Package debugger runs local GnoVM debugging sessions through the GnoVM's
// own debugger hook. It never fakes execution and never runs guest code for
// inspection.
package debugger

import (
	"fmt"
	"strings"

	"github.com/realmlens/gnolens/trace"
)

// Status is the lifecycle state of a debugger session.
type Status string

const (
	StatusStarting Status = "starting"
	StatusPaused   Status = "paused"
	StatusRunning  Status = "running"
	StatusFinished Status = "finished"
	StatusFailed   Status = "failed"
	StatusStopped  Status = "stopped"
)

// Error is a coded debugger error. The HTTP layer maps Code to a status.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Message }

func errf(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

// BreakpointInput is a breakpoint request from a client.
type BreakpointInput struct {
	PkgPath string `json:"pkgPath,omitempty"`
	File    string `json:"file"`
	Line    int    `json:"line"`
}

// Breakpoint is a validated source breakpoint stored by the session.
type Breakpoint struct {
	ID      int    `json:"id"`
	PkgPath string `json:"pkgPath,omitempty"`
	File    string `json:"file"`
	Line    int    `json:"line"`
}

// SourceFile describes one source file loaded for a session.
type SourceFile struct {
	PkgPath string `json:"pkgPath"`
	File    string `json:"file"`
	Lines   int    `json:"lines"`
}

// PackageInfo is one safe debug fixture in the package catalog.
type PackageInfo struct {
	ID      string       `json:"id"`
	PkgPath string       `json:"pkgPath"`
	Files   []SourceFile `json:"files"`
}

// Location is the real VM source location at a pause.
type Location struct {
	Available bool   `json:"available"`
	PkgPath   string `json:"pkgPath,omitempty"`
	File      string `json:"file,omitempty"`
	Line      int    `json:"line,omitempty"`
	Column    int    `json:"column,omitempty"`
	Note      string `json:"note,omitempty"`
}

// Frame is one named call frame on the live VM stack.
type Frame struct {
	Index     int                    `json:"index"`
	Function  string                 `json:"function"`
	PkgPath   string                 `json:"pkgPath,omitempty"`
	File      string                 `json:"file,omitempty"`
	Line      int                    `json:"line,omitempty"`
	IsNative  bool                   `json:"isNative"`
	DeclFile  string                 `json:"declFile,omitempty"`
	DeclLine  int                    `json:"declLine,omitempty"`
	CallFile  string                 `json:"callFile,omitempty"`
	CallLine  int                    `json:"callLine,omitempty"`
	Variables map[string]trace.Value `json:"variables"`
	Truncated bool                   `json:"truncated,omitempty"`
	Note      string                 `json:"note,omitempty"`
}

// State is an immutable snapshot of a session.
type State struct {
	SessionID       string       `json:"sessionId"`
	Status          Status       `json:"status"`
	Reason          string       `json:"reason,omitempty"`
	PackageID       string       `json:"packageId"`
	PkgPath         string       `json:"pkgPath"`
	Location        Location     `json:"location"`
	Frames          []Frame      `json:"frames"`
	FrameCount      int          `json:"frameCount"`
	FramesTruncated bool         `json:"framesTruncated"`
	Breakpoints     []Breakpoint `json:"breakpoints"`
	Files           []SourceFile `json:"files"`
	Logs            []string     `json:"logs"`
	Error           string       `json:"error,omitempty"`
	Messages        []string     `json:"messages"`
	Revision        uint64       `json:"revision"`
	Steps           int          `json:"steps"`
	UpdatedAt       int64        `json:"updatedAt"`
}

// SourceContent is one loaded source file returned to the editor.
type SourceContent struct {
	PkgPath   string `json:"pkgPath"`
	File      string `json:"file"`
	Text      string `json:"text"`
	LineCount int    `json:"lineCount"`
}

// baseOf returns the base file name without a directory.
func baseOf(p string) string {
	if i := strings.LastIndexAny(p, "/\\"); i >= 0 {
		return p[i+1:]
	}
	return p
}

func lineCount(text string) int {
	if text == "" {
		return 0
	}
	n := strings.Count(text, "\n") + 1
	if strings.HasSuffix(text, "\n") {
		n--
	}
	return n
}
