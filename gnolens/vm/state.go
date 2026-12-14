package vm

import (
	"sort"

	gno "github.com/gnolang/gno/gnovm/pkg/gnolang"
	"github.com/realmlens/gnolens/trace"
)

// snapshotPackage reads the package-level values of one package from the VM
// store. The names come from the package block, the values from the same
// block, so a name is never paired with a value of another variable.
func snapshotPackage(m *gno.Machine, pkgPath string) map[string]string {
	out := map[string]string{}
	if m == nil || m.Store == nil || pkgPath == "" {
		return out
	}
	pv := m.Store.GetPackage(pkgPath, false)
	if pv == nil {
		return out
	}
	blk := pv.GetBlock(m.Store)
	if blk == nil || blk.Source == nil {
		return out
	}
	for _, name := range blk.Source.GetBlockNames() {
		n := string(name)
		if n == "" || n == "_" {
			continue
		}
		idx, ok := blk.Source.GetLocalIndex(name)
		if !ok || int(idx) >= len(blk.Values) {
			continue
		}
		value := blk.Values[idx]
		if !value.IsDefined() {
			continue
		}
		out[n] = formatStored(value)
	}
	return out
}

// formatStored unwraps the heap box a package variable lives in, then prints
// the scalar with the same safe printer the locals use. A mutable package
// variable is stored as a heap item that holds the real value, so without this
// unwrap every variable would read "<heapitem>".
func formatStored(tv gno.TypedValue) string {
	for i := 0; i < 4; i++ {
		if tv.T == nil || tv.T.Kind() != gno.HeapItemKind {
			break
		}
		hv, ok := tv.V.(*gno.HeapItemValue)
		if !ok {
			break
		}
		tv = hv.Value
	}
	return formatLocal(tv)
}

// snapshotPackages reads several packages in one pass.
func snapshotPackages(m *gno.Machine, paths []string) map[string]map[string]string {
	out := make(map[string]map[string]string, len(paths))
	for _, path := range paths {
		out[path] = snapshotPackage(m, path)
	}
	return out
}

// diffState returns the changes between two snapshots, sorted by name.
func diffState(before, after map[string]string) []trace.StateChange {
	changes := make([]trace.StateChange, 0)

	for name, value := range after {
		old, ok := before[name]
		if !ok {
			changes = append(changes, trace.StateChange{Name: name, After: value, Kind: "added"})
			continue
		}
		if old != value {
			changes = append(changes, trace.StateChange{Name: name, Before: old, After: value, Kind: "changed"})
		}
	}
	for name, value := range before {
		if _, ok := after[name]; !ok {
			changes = append(changes, trace.StateChange{Name: name, Before: value, Kind: "removed"})
		}
	}

	sort.Slice(changes, func(i, j int) bool { return changes[i].Name < changes[j].Name })
	return changes
}
