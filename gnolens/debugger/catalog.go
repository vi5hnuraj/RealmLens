package debugger

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

const maxSourceBytes = 512 * 1024

var (
	pkgIDRe      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	pkgPathRe    = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_./~-]{0,199}$`)
	moduleLineRe = regexp.MustCompile(`(?m)^\s*module\s*=\s*"([^"]+)"`)
	importRe     = regexp.MustCompile(`"(gno\.land/[A-Za-z0-9_./~-]+)"`)
)

type sourceEntry struct {
	File string
	Text string
	Dir  string
}

type packageEntry struct {
	Info    PackageInfo
	Dir     string
	Sources map[string]string // base file name -> text, direct .gno files
}

func (p packageEntry) content() SourceContent {
	text := p.Sources[p.Info.Files[0].File]
	return SourceContent{PkgPath: p.Info.PkgPath, File: p.Info.Files[0].File, Text: text, LineCount: lineCount(text)}
}

// loadCatalog reads only immediate child directories of root. Each safe
// directory with a top-level .gno file becomes one package. Symlinks and
// nested arbitrary paths are skipped.
func loadCatalog(root string) (map[string]packageEntry, []string, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, nil, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, nil, err
	}
	if !info.IsDir() {
		return nil, nil, fmt.Errorf("debug package root is not a directory")
	}
	dirEntries, err := os.ReadDir(abs)
	if err != nil {
		return nil, nil, err
	}
	out := make(map[string]packageEntry)
	ids := make([]string, 0)
	for _, de := range dirEntries {
		if !de.IsDir() || !pkgIDRe.MatchString(de.Name()) {
			continue
		}
		dir := filepath.Join(abs, de.Name())
		files, err := readPackageSources(dir)
		if err != nil || len(files) == 0 {
			continue
		}
		pkgPath := readModulePath(dir, de.Name())
		if pkgPath == "" || !pkgPathRe.MatchString(pkgPath) {
			continue
		}
		infos := make([]SourceFile, 0, len(files))
		names := make([]string, 0, len(files))
		for name := range files {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			infos = append(infos, SourceFile{PkgPath: pkgPath, File: name, Lines: lineCount(files[name])})
		}
		out[de.Name()] = packageEntry{
			Info:    PackageInfo{ID: de.Name(), PkgPath: pkgPath, Files: infos},
			Dir:     dir,
			Sources: files,
		}
		ids = append(ids, de.Name())
	}
	sort.Strings(ids)
	return out, ids, nil
}

// readPackageSources reads direct regular .gno files from one package dir,
// bounded by maxSourceBytes.
func readPackageSources(dir string) (map[string]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := make(map[string]string)
	for _, de := range entries {
		name := de.Name()
		if !strings.HasSuffix(name, ".gno") || de.Type()&os.ModeSymlink != 0 || !de.Type().IsRegular() {
			continue
		}
		if baseOf(name) != name || strings.Contains(name, "..") {
			continue
		}
		info, err := de.Info()
		if err != nil || info.Size() > maxSourceBytes {
			continue
		}
		body, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		out[name] = string(body)
	}
	return out, nil
}

func readModulePath(dir, id string) string {
	body, err := os.ReadFile(filepath.Join(dir, "gnomod.toml"))
	if err == nil {
		if m := moduleLineRe.FindStringSubmatch(string(body)); len(m) == 2 {
			return strings.TrimSpace(m[1])
		}
	}
	return "gno.land/r/demo/" + id
}

// resolveDeps finds imports that match another catalog package and returns
// those packages in dependency-first order. Imports that are not in the
// catalog (for example standard libraries) are left to the Gno machine.
func resolveDeps(main packageEntry, catalog map[string]packageEntry) ([]packageEntry, error) {
	byPath := make(map[string]string, len(catalog))
	for id, entry := range catalog {
		byPath[entry.Info.PkgPath] = id
	}
	seen := map[string]bool{main.Info.ID: true}
	var deps []packageEntry
	var visit func(entry packageEntry) error
	visit = func(entry packageEntry) error {
		names := make([]string, 0, len(entry.Sources))
		for name := range entry.Sources {
			names = append(names, name)
		}
		sort.Strings(names)
		seenImport := map[string]bool{}
		for _, name := range names {
			for _, m := range importRe.FindAllStringSubmatch(entry.Sources[name], -1) {
				imp := m[1]
				if seenImport[imp] {
					continue
				}
				seenImport[imp] = true
				id, ok := byPath[imp]
				if !ok || seen[id] {
					continue
				}
				dep, ok := catalog[id]
				if !ok {
					continue
				}
				seen[id] = true
				if err := visit(dep); err != nil {
					return err
				}
				deps = append(deps, dep)
			}
		}
		return nil
	}
	if err := visit(main); err != nil {
		return nil, err
	}
	return deps, nil
}
