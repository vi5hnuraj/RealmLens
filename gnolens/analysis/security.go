package analysis

import (
	"fmt"
	"go/ast"
	"go/token"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/gnolang/gno/gnovm/pkg/parser"
	"github.com/realmlens/gnolens/trace"
)

// Evidence points at the exact source location or trace event behind a
// finding.
type Evidence struct {
	Realm    string `json:"realm,omitempty"`
	File     string `json:"file,omitempty"`
	Line     uint64 `json:"line,omitempty"`
	Function string `json:"function,omitempty"`
	Seq      int    `json:"seq,omitempty"`
}

// Finding is one security check result.
//
// Confidence is "confirmed" only for a fact an execution actually showed
// (for example a recorded cross-realm call). Static source patterns are
// always "heuristic": they can be a real issue or a false alarm, and the
// message says what matched.
type Finding struct {
	Rule       string   `json:"rule"`
	Title      string   `json:"title"`
	Severity   string   `json:"severity"`   // info, warning
	Confidence string   `json:"confidence"` // confirmed, heuristic
	Message    string   `json:"message"`
	Evidence   Evidence `json:"evidence"`
}

// Static rule names.
const (
	RuleMissingOriginCheck = "missing-origin-check"
	RuleRecoverInStateFunc = "recover-in-state-function"
	RuleUnboundedLoop      = "unbounded-loop"
	RuleSelfRecursion      = "self-recursion"
)

// Trace rule names.
const (
	RuleCrossRealmCall       = "cross-realm-call"
	RuleStateChangeAtFailure = "state-change-before-failure"
)

// authHelpers are names whose presence in a function body is treated as a
// caller check. The list is a heuristic: a project may check the caller in
// another way, and then the warning is a false alarm.
var authHelpers = map[string]bool{
	"AssertOriginCall": true,
	"Previous":         true,
	"PreviousRealm":    true,
	"OriginCaller":     true,
	"IsOriginCall":     true,
	"IsUserCall":       true,
}

// CheckSource runs static rules over .gno source files.
//
// The parser is the Gno parser, so the AST is the real one. Every finding from
// this function is heuristic. A parse error is returned as an error and no
// finding for that file is made.
func CheckSource(files map[string]string, realm string) ([]Finding, error) {
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)

	findings := make([]Finding, 0)
	for _, name := range names {
		src := files[name]
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, name, src, parser.Mode(0))
		if err != nil {
			return nil, fmt.Errorf("parse %s: %w", name, err)
		}
		pkgVars := packageVars(file)
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil || fn.Name == nil {
				continue
			}
			findings = append(findings, checkFunction(fset, fn, pkgVars, realm, name)...)
		}
	}
	sortFindings(findings)
	return findings, nil
}

// packageVars collects the names of package-level var declarations in one
// file. Writes are matched against these names.
func packageVars(file *ast.File) map[string]bool {
	out := map[string]bool{}
	for _, decl := range file.Decls {
		gen, ok := decl.(*ast.GenDecl)
		if !ok || gen.Tok != token.VAR {
			continue
		}
		for _, spec := range gen.Specs {
			vs, ok := spec.(*ast.ValueSpec)
			if !ok {
				continue
			}
			for _, ident := range vs.Names {
				if ident != nil && ident.Name != "" && ident.Name != "_" {
					out[ident.Name] = true
				}
			}
		}
	}
	return out
}

func checkFunction(fset *token.FileSet, fn *ast.FuncDecl, pkgVars map[string]bool, realm, file string) []Finding {
	name := fn.Name.Name
	if name == "" || name == "_" {
		return nil
	}
	lineOf := func(pos token.Pos) uint64 {
		if !pos.IsValid() {
			return 0
		}
		return uint64(fset.Position(pos).Line)
	}

	stateWriteLine := uint64(0)
	stateWriteIdent := ""
	recoverLine := uint64(0)
	loopLine := uint64(0)
	selfCallLine := uint64(0)
	hasAuth := false

	ast.Inspect(fn.Body, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.AssignStmt:
			if stateWriteLine == 0 {
				for _, lhs := range node.Lhs {
					if id, ok := lhs.(*ast.Ident); ok && pkgVars[id.Name] {
						stateWriteLine = lineOf(node.Pos())
						stateWriteIdent = id.Name
						break
					}
				}
			}
		case *ast.IncDecStmt:
			if stateWriteLine == 0 {
				if id, ok := node.X.(*ast.Ident); ok && pkgVars[id.Name] {
					stateWriteLine = lineOf(node.Pos())
					stateWriteIdent = id.Name
				}
			}
		case *ast.ForStmt:
			if loopLine == 0 && node.Init == nil && node.Cond == nil && node.Post == nil {
				loopLine = lineOf(node.Pos())
			}
		case *ast.CallExpr:
			callee := ""
			switch fun := node.Fun.(type) {
			case *ast.Ident:
				callee = fun.Name
			case *ast.SelectorExpr:
				callee = fun.Sel.Name
			}
			if callee == "" {
				return true
			}
			if authHelpers[callee] {
				hasAuth = true
			}
			if callee == "recover" && recoverLine == 0 {
				recoverLine = lineOf(node.Pos())
			}
			if callee == name && selfCallLine == 0 {
				selfCallLine = lineOf(node.Pos())
			}
		}
		return true
	})

	findings := make([]Finding, 0, 4)
	exported := isExported(name)

	if exported && stateWriteLine > 0 && !hasAuth && strings.HasPrefix(realm, "gno.land/r/") {
		findings = append(findings, Finding{
			Rule:       RuleMissingOriginCheck,
			Title:      "Exported function writes package state without a caller check",
			Severity:   "warning",
			Confidence: "heuristic",
			Message: fmt.Sprintf("%s writes package variable %q at line %d and no call to an origin or previous-realm check was found in its body. Heuristic: the function may be guarded another way, or it may be a real access-control gap.",
				name, stateWriteIdent, stateWriteLine),
			Evidence: Evidence{Realm: realm, File: file, Line: stateWriteLine, Function: name},
		})
	}
	if stateWriteLine > 0 && recoverLine > 0 {
		findings = append(findings, Finding{
			Rule:       RuleRecoverInStateFunc,
			Title:      "recover() in a function that writes package state",
			Severity:   "warning",
			Confidence: "heuristic",
			Message: fmt.Sprintf("%s calls recover() at line %d and writes package variable %q. A recovered panic can hide a failed invariant and leave partial state changes. Heuristic: recover is not always wrong.",
				name, recoverLine, stateWriteIdent),
			Evidence: Evidence{Realm: realm, File: file, Line: recoverLine, Function: name},
		})
	}
	if loopLine > 0 {
		findings = append(findings, Finding{
			Rule:       RuleUnboundedLoop,
			Title:      "Loop with no condition",
			Severity:   "warning",
			Confidence: "heuristic",
			Message: fmt.Sprintf("%s has a for loop with no condition at line %d. Such a loop runs until return or break and can exhaust gas. Heuristic: a break inside may bound it.",
				name, loopLine),
			Evidence: Evidence{Realm: realm, File: file, Line: loopLine, Function: name},
		})
	}
	if selfCallLine > 0 {
		findings = append(findings, Finding{
			Rule:       RuleSelfRecursion,
			Title:      "Direct self-recursion",
			Severity:   "info",
			Confidence: "heuristic",
			Message: fmt.Sprintf("%s calls itself at line %d. Recursion is valid Gno; it is listed because unbounded depth consumes gas. Heuristic: a base case may bound it.",
				name, selfCallLine),
			Evidence: Evidence{Realm: realm, File: file, Line: selfCallLine, Function: name},
		})
	}
	return findings
}

func isExported(name string) bool {
	if name == "" {
		return false
	}
	r, _ := utf8.DecodeRuneInString(name)
	return unicode.IsUpper(r)
}

// CheckTrace runs dynamic rules over a recorded run.
//
// Only facts present in the record are reported, so every finding is
// "confirmed" for that run. A rule does not claim that the observed behavior
// is a vulnerability; the message says what was observed.
func CheckTrace(calls []trace.CallEvent, errText string, diffs map[string]trace.StateDiff) []Finding {
	findings := make([]Finding, 0)

	for _, ev := range calls {
		if ev.Kind != "enter" || !ev.CrossRealm {
			continue
		}
		caller := ev.CallerFunc
		if caller == "" {
			caller = "(unknown caller)"
		}
		findings = append(findings, Finding{
			Rule:       RuleCrossRealmCall,
			Title:      "Cross-realm call",
			Severity:   "info",
			Confidence: "confirmed",
			Message: fmt.Sprintf("Recorded call from %s at %s:%d into %s.%s in realm %s. Confirmed from the VM frame stack. It is informational: cross-realm calls are normal in Gno, and this one may need a closer look if the target realm is not trusted.",
				caller, ev.CallerFile, ev.CallerLine, ev.Realm, ev.Function, ev.Realm),
			Evidence: Evidence{
				Realm:    ev.Realm,
				File:     ev.CallerFile,
				Line:     ev.CallerLine,
				Function: ev.Function,
				Seq:      ev.Seq,
			},
		})
	}

	changedRealms := make([]string, 0)
	totalChanges := 0
	for realm, diff := range diffs {
		if len(diff.Changes) == 0 {
			continue
		}
		changedRealms = append(changedRealms, fmt.Sprintf("%s (%d)", realm, len(diff.Changes)))
		totalChanges += len(diff.Changes)
	}
	if strings.TrimSpace(errText) != "" && totalChanges > 0 {
		sort.Strings(changedRealms)
		findings = append(findings, Finding{
			Rule:       RuleStateChangeAtFailure,
			Title:      "Run failed after package state changed",
			Severity:   "warning",
			Confidence: "confirmed",
			Message: fmt.Sprintf("The run failed with %q and %d package state value(s) changed in: %s. Confirmed from the local store snapshots and the recorded error. On chain a failed transaction does not commit its writes; the local store can show them, so do not treat them as committed state.",
				errText, totalChanges, strings.Join(changedRealms, ", ")),
			Evidence: Evidence{Realm: changedRealms[0]},
		})
	}

	sortFindings(findings)
	return findings
}

// sortFindings orders findings by confidence (confirmed first), then rule,
// file, line and sequence.
func sortFindings(findings []Finding) {
	sort.SliceStable(findings, func(i, j int) bool {
		a, b := findings[i], findings[j]
		if a.Confidence != b.Confidence {
			return a.Confidence == "confirmed"
		}
		if a.Evidence.File != b.Evidence.File {
			return a.Evidence.File < b.Evidence.File
		}
		if a.Evidence.Line != b.Evidence.Line {
			return a.Evidence.Line < b.Evidence.Line
		}
		if a.Evidence.Seq != b.Evidence.Seq {
			return a.Evidence.Seq < b.Evidence.Seq
		}
		return a.Rule < b.Rule
	})
}
