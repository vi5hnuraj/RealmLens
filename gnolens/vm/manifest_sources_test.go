package vm

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestWriteSourceManifestRecordsSourceDigests(t *testing.T) {
	pkgDir := t.TempDir()
	src := []byte("package demo\n\nfunc Add(a int) int { return a + 1 }\n")
	if err := os.WriteFile(filepath.Join(pkgDir, "main.gno"), src, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "gnomod.toml"), []byte("module = \"gno.land/r/demo/x\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	out := t.TempDir()
	writeSourceManifest(Options{PkgDir: pkgDir, PkgPath: "gno.land/r/demo/x", OutDir: out})

	raw, err := os.ReadFile(filepath.Join(out, SourceManifestName))
	if err != nil {
		t.Fatalf("read source manifest: %v", err)
	}
	var entries []sourceEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		t.Fatalf("decode source manifest: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("want 1 entry, got %d", len(entries))
	}
	sum := sha256.Sum256(src)
	if got, want := entries[0].SHA256["main.gno"], hex.EncodeToString(sum[:]); got != want {
		t.Fatalf("digest = %q, want %q", got, want)
	}
	if _, ok := entries[0].SHA256["gnomod.toml"]; ok {
		t.Fatal("non-.gno file must not be digested")
	}
}

func TestWriteSourceManifestKeepsOldEntryWithoutDigest(t *testing.T) {
	out := t.TempDir()
	old := []byte(`[{"realm":"gno.land/r/demo/old","dir":"/tmp/old"}]`)
	if err := os.WriteFile(filepath.Join(out, SourceManifestName), old, 0o644); err != nil {
		t.Fatal(err)
	}
	pkgDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(pkgDir, "main.gno"), []byte("package x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeSourceManifest(Options{PkgDir: pkgDir, PkgPath: "gno.land/r/demo/x", OutDir: out})

	raw, err := os.ReadFile(filepath.Join(out, SourceManifestName))
	if err != nil {
		t.Fatalf("read source manifest: %v", err)
	}
	var entries []sourceEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		t.Fatalf("decode source manifest: %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("want 2 entries, got %d", len(entries))
	}
	var oldEntry, newEntry *sourceEntry
	for i := range entries {
		switch entries[i].Realm {
		case "gno.land/r/demo/old":
			oldEntry = &entries[i]
		case "gno.land/r/demo/x":
			newEntry = &entries[i]
		}
	}
	if oldEntry == nil || newEntry == nil {
		t.Fatalf("missing entry in %+v", entries)
	}
	if oldEntry.SHA256 != nil {
		t.Fatalf("old entry should keep no digest, got %+v", oldEntry.SHA256)
	}
	if len(newEntry.SHA256) == 0 {
		t.Fatal("new entry must carry source digests")
	}
}
