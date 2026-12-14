package trace

import (
	"encoding/json"
	"fmt"
	"os"
)

// FormatVersion is the trace format version written into the manifest.
//
// The node tree, the operation record, the state diff and the error dump are
// separate files. None of them changed shape in this version, so version 2
// means "these four kinds exist and are listed in the manifest".
const FormatVersion = 2

// ManifestKind names one trace artifact kind.
const (
	KindTrace = "trace"
	KindOps   = "ops"
	KindError = "error"
	KindDiff  = "diff"
)

// ManifestFile is one artifact with its digest.
type ManifestFile struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	SHA256 string `json:"sha256"`
}

// ManifestRun describes one traced execution.
type ManifestRun struct {
	TraceID     string         `json:"traceId"`
	Instruction uint64         `json:"instruction"`
	Format      int            `json:"formatVersion"`
	Files       []ManifestFile `json:"files"`
}

// Manifest is the integrity index for a trace directory. It is additive: a
// directory without one still loads, and older readers ignore it.
type Manifest struct {
	Format  int                    `json:"formatVersion"`
	Runs    map[string]ManifestRun `json:"runs"`
	Unknown []string               `json:"-"`
}

// LoadManifest reads the manifest. A missing or damaged file returns an empty
// manifest, never an error, because a trace must stay readable without it.
func LoadManifest(path string) *Manifest {
	out := &Manifest{Format: FormatVersion, Runs: map[string]ManifestRun{}}
	raw, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	var parsed Manifest
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed.Runs == nil {
		return out
	}
	if parsed.Format > 0 {
		out.Format = parsed.Format
	}
	out.Runs = parsed.Runs
	return out
}

// SaveManifest writes the manifest with stable key order, so the same runs
// always produce the same bytes.
func SaveManifest(m *Manifest, path string) error {
	if m.Runs == nil {
		m.Runs = map[string]ManifestRun{}
	}
	m.Format = FormatVersion
	body, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal manifest: %w", err)
	}
	return os.WriteFile(path, append(body, '\n'), 0o644)
}

// AddRun records one run and drops the entries it replaced, so a re-run of the
// same id does not leave stale names.
func (m *Manifest) AddRun(run ManifestRun, files []string) {
	run.Format = FormatVersion
	run.Files = make([]ManifestFile, 0, len(files))
	for _, file := range files {
		run.Files = append(run.Files, ManifestFile{Name: file, Kind: kindOf(file)})
	}
	m.Runs[run.TraceID] = run
}

// kindOf classifies a trace file by its suffix.
func kindOf(name string) string {
	switch {
	case errSuffix(name, "_error.json"):
		return KindError
	case errSuffix(name, "_ops.json"):
		return KindOps
	case errSuffix(name, "_diff.json"):
		return KindDiff
	default:
		return KindTrace
	}
}

func errSuffix(name, suffix string) bool {
	return len(name) >= len(suffix) && name[len(name)-len(suffix):] == suffix
}
