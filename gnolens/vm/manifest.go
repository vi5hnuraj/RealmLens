package vm

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"

	"github.com/realmlens/gnolens/trace"
)

// ManifestName is the integrity index written next to the trace files.
const ManifestName = "realmlens-manifest.json"

// writeManifest records every file of this run with its SHA-256 digest, and
// keeps the runs that are already in the directory.
func (t *Tracer) writeManifest(files []string) error {
	if len(files) == 0 {
		return nil
	}
	path := filepath.Join(t.opts.OutDir, ManifestName)
	manifest := trace.LoadManifest(path)

	names := make([]string, 0, len(files))
	for _, file := range files {
		names = append(names, filepath.Base(file))
	}
	run := trace.ManifestRun{TraceID: t.opts.TxID, Instruction: uint64(t.opts.Instruction)}
	manifest.AddRun(run, names)
	for i := range manifest.Runs[run.TraceID].Files {
		entry := &manifest.Runs[run.TraceID].Files[i]
		if digest, err := fileDigest(filepath.Join(t.opts.OutDir, entry.Name)); err == nil {
			entry.SHA256 = digest
		}
	}
	return trace.SaveManifest(manifest, path)
}

func fileDigest(path string) (string, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:]), nil
}
