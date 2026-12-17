package vm

import (
	"fmt"
	"reflect"

	gno "github.com/gnolang/gno/gnovm/pkg/gnolang"
	"github.com/realmlens/gnolens/trace"
)

// RenderValue turns one live VM value into a bounded tree for the debugger.
// It reads guest memory directly and never runs Gno code.
func RenderValue(tv gno.TypedValue) trace.Value {
	return renderValue(tv)
}

// renderValue turns one live VM value into a bounded tree.
//
// The renderer reads guest memory directly. It never calls Sprint, Eval or any
// Gno method, so a String() method or a realm expression cannot run during
// inspection. Four limits apply: depth, children per container, total nodes,
// and a cycle check on the identity of each pointer, slice, map or struct.
func renderValue(tv gno.TypedValue) trace.Value {
	state := &renderState{seen: map[uintptr]bool{}}
	return state.value(tv, "", 0)
}

type renderState struct {
	nodes int
	seen  map[uintptr]bool
}

// identity returns a pointer identity for a value that can form a cycle. A
// zero result means the value cannot cycle.
func identity(v any) uintptr {
	if v == nil {
		return 0
	}
	rv := reflect.ValueOf(v)
	switch rv.Kind() {
	case reflect.Pointer, reflect.Map, reflect.Slice, reflect.UnsafePointer:
		return rv.Pointer()
	default:
		return 0
	}
}

func (s *renderState) budgetLeft() bool {
	return s.nodes < trace.MaxValueNodes
}

func (s *renderState) limitNote(depth int) string {
	switch {
	case depth >= trace.MaxValueDepth:
		return "depth limit reached"
	case !s.budgetLeft():
		return "node limit reached"
	default:
		return ""
	}
}

// value renders one typed value. key is the field name or map key it sits
// under, when there is one.
func (s *renderState) value(tv gno.TypedValue, key string, depth int) trace.Value {
	out := trace.Value{Key: key}
	if tv.T == nil {
		out.Kind = "unavailable"
		out.Note = "no type information"
		return out
	}
	out.Type = tv.T.String()

	if !tv.IsDefined() {
		out.Kind = "unavailable"
		out.Note = "value is not defined at this point"
		return out
	}

	// A mutable package value lives in a heap box. Unwrap it so the reader
	// sees the value and not the box.
	if tv.T.Kind() == gno.HeapItemKind {
		if hv, ok := tv.V.(*gno.HeapItemValue); ok && hv != nil {
			out = s.value(hv.Value, key, depth)
			return out
		}
	}

	s.nodes++
	if depth >= trace.MaxValueDepth {
		out.Kind = "unavailable"
		out.Text = scalarText(tv)
		out.Note = "depth limit reached"
		return out
	}
	if !s.budgetLeft() {
		out.Kind = "unavailable"
		out.Text = scalarText(tv)
		out.Note = "node limit reached"
		return out
	}

	switch tv.T.Kind() {
	case gno.StructKind:
		return s.structValue(out, tv, depth)
	case gno.ArrayKind:
		return s.arrayValue(out, tv, depth)
	case gno.SliceKind:
		return s.sliceValue(out, tv, depth)
	case gno.MapKind:
		return s.mapValue(out, tv, depth)
	case gno.PointerKind:
		return s.pointerValue(out, tv, depth)
	case gno.RefTypeKind:
		out.Kind = "ref"
		if rv, ok := tv.V.(gno.RefValue); ok && rv.ObjectID != (gno.ObjectID{}) {
			out.Note = "reference to a stored object; the object is not read here"
		} else {
			out.Note = "reference is not resolvable at this point"
		}
		return out
	case gno.FuncKind:
		out.Kind = "unavailable"
		out.Note = "function value; not inspected"
		return out
	case gno.PackageKind:
		out.Kind = "unavailable"
		out.Note = "package value; not inspected"
		return out
	}

	out.Kind = "scalar"
	out.Text = scalarText(tv)
	return out
}

func (s *renderState) enter(out trace.Value, v any) (trace.Value, bool) {
	id := identity(v)
	if id == 0 {
		return out, false
	}
	if s.seen[id] {
		out.Note = "cycle: this value is already shown above"
		return out, true
	}
	s.seen[id] = true
	return out, false
}

func (s *renderState) structValue(out trace.Value, tv gno.TypedValue, depth int) trace.Value {
	sv, ok := tv.V.(*gno.StructValue)
	if !ok || sv == nil {
		out.Kind = "unavailable"
		out.Note = "struct value is not readable"
		return out
	}
	out.Kind = "struct"
	if out, stop := s.enter(out, sv); stop {
		return out
	}

	var fields []gno.FieldType
	if st, ok := underlyingType(tv.T).(*gno.StructType); ok && st != nil {
		fields = st.Fields
	}
	for i := range sv.Fields {
		if i >= trace.MaxValueItems {
			out.Note = "item limit reached"
			break
		}
		if !s.budgetLeft() {
			out.Note = "node limit reached"
			break
		}
		name := "#" + itoa(i)
		if i < len(fields) {
			name = string(fields[i].Name)
		}
		out.Children = append(out.Children, s.value(sv.Fields[i], name, depth+1))
	}
	return out
}

func (s *renderState) arrayValue(out trace.Value, tv gno.TypedValue, depth int) trace.Value {
	av, ok := tv.V.(*gno.ArrayValue)
	if !ok || av == nil {
		out.Kind = "unavailable"
		out.Note = "array value is not readable"
		return out
	}
	out.Kind = "array"
	if out, stop := s.enter(out, av); stop {
		return out
	}
	// A byte slice or array is shown as text, not as hundreds of numbers.
	if isByteType(tv.T) {
		out.Text = string(av.GetReadonlyBytes())
		out.Note = "byte array"
		return out
	}
	for i := range av.List {
		if i >= trace.MaxValueItems {
			out.Note = "item limit reached"
			break
		}
		if !s.budgetLeft() {
			out.Note = "node limit reached"
			break
		}
		out.Children = append(out.Children, s.value(av.List[i], "#"+itoa(i), depth+1))
	}
	return out
}

func (s *renderState) sliceValue(out trace.Value, tv gno.TypedValue, depth int) trace.Value {
	sv, ok := tv.V.(*gno.SliceValue)
	if !ok || sv == nil {
		out.Kind = "unavailable"
		out.Note = "slice value is not readable"
		return out
	}
	out.Kind = "slice"
	if out, stop := s.enter(out, sv); stop {
		return out
	}
	if isByteType(tv.T) {
		out.Text = "[" + itoa(sv.Length) + "]byte"
		out.Note = "byte slice; contents not expanded"
		return out
	}
	var base *gno.ArrayValue
	switch bv := sv.Base.(type) {
	case *gno.ArrayValue:
		base = bv
	case gno.RefValue:
		out.Note = "slice backing array is a stored reference; not read here"
		return out
	}
	if base == nil {
		out.Note = "slice has no backing array"
		return out
	}
	for i := 0; i < sv.Length; i++ {
		if i >= trace.MaxValueItems {
			out.Note = "item limit reached"
			break
		}
		if !s.budgetLeft() {
			out.Note = "node limit reached"
			break
		}
		idx := sv.Offset + i
		if idx < 0 || idx >= len(base.List) {
			out.Note = "slice range is outside its backing array"
			break
		}
		out.Children = append(out.Children, s.value(base.List[idx], "#"+itoa(i), depth+1))
	}
	return out
}

func (s *renderState) mapValue(out trace.Value, tv gno.TypedValue, depth int) trace.Value {
	mv, ok := tv.V.(*gno.MapValue)
	if !ok || mv == nil {
		out.Kind = "unavailable"
		out.Note = "map value is not readable"
		return out
	}
	out.Kind = "map"
	if out, stop := s.enter(out, mv); stop {
		return out
	}
	if mv.List == nil {
		out.Note = "empty map"
		return out
	}
	n := 0
	for item := mv.List.Head; item != nil; item = item.Next {
		if n >= trace.MaxValueItems {
			out.Note = "item limit reached"
			break
		}
		if !s.budgetLeft() {
			out.Note = "node limit reached"
			break
		}
		keyText := scalarText(item.Key)
		out.Children = append(out.Children, s.value(item.Value, keyText, depth+1))
		n++
	}
	return out
}

func (s *renderState) pointerValue(out trace.Value, tv gno.TypedValue, depth int) trace.Value {
	var pv *gno.PointerValue
	switch p := tv.V.(type) {
	case *gno.PointerValue:
		pv = p
	case gno.PointerValue:
		pv = &p
	}
	if pv == nil {
		out.Kind = "unavailable"
		out.Note = "pointer value is not readable"
		return out
	}
	if pv.TV == nil {
		out.Kind = "pointer"
		out.Text = "nil"
		out.Note = "nil pointer"
		return out
	}
	out.Kind = "pointer"
	if out, stop := s.enter(out, pv.TV); stop {
		return out
	}
	inner := s.value(*pv.TV, "", depth+1)
	inner.Key = "*"
	out.Children = []trace.Value{inner}
	return out
}

// underlyingType removes the named-type wrapper, because field and element
// information lives on the base type.
func underlyingType(t gno.Type) gno.Type {
	for i := 0; i < 4; i++ {
		dt, ok := t.(*gno.DeclaredType)
		if !ok || dt == nil || dt.Base == nil {
			break
		}
		t = dt.Base
	}
	return t
}

func isByteType(t gno.Type) bool {
	t = underlyingType(t)
	switch t.Kind() {
	case gno.ArrayKind:
		if at, ok := t.(*gno.ArrayType); ok && at != nil && at.Elt != nil {
			return at.Elt.Kind() == gno.Uint8Kind
		}
	case gno.SliceKind:
		if st, ok := t.(*gno.SliceType); ok && st != nil && st.Elt != nil {
			return st.Elt.Kind() == gno.Uint8Kind
		}
	}
	return false
}

// scalarText prints a scalar value without running Gno code.
func scalarText(tv gno.TypedValue) (s string) {
	defer func() {
		if recover() != nil {
			s = "<unprintable>"
		}
	}()
	if tv.T == nil {
		return ""
	}
	switch tv.T.Kind() {
	case gno.BoolKind:
		s = fmt.Sprint(tv.GetBool())
	case gno.StringKind:
		s = tv.GetString()
	case gno.IntKind:
		s = fmt.Sprint(tv.GetInt())
	case gno.Int8Kind:
		s = fmt.Sprint(tv.GetInt8())
	case gno.Int16Kind:
		s = fmt.Sprint(tv.GetInt16())
	case gno.Int32Kind:
		s = fmt.Sprint(tv.GetInt32())
	case gno.Int64Kind:
		s = fmt.Sprint(tv.GetInt64())
	case gno.UintKind:
		s = fmt.Sprint(tv.GetUint())
	case gno.Uint8Kind:
		s = fmt.Sprint(tv.GetUint8())
	case gno.Uint16Kind:
		s = fmt.Sprint(tv.GetUint16())
	case gno.Uint32Kind:
		s = fmt.Sprint(tv.GetUint32())
	case gno.Uint64Kind:
		s = fmt.Sprint(tv.GetUint64())
	case gno.Float32Kind:
		s = fmt.Sprint(tv.GetFloat32())
	case gno.Float64Kind:
		s = fmt.Sprint(tv.GetFloat64())
	default:
		s = "<" + tv.T.String() + ">"
	}
	if len(s) > 512 {
		s = s[:512] + "..."
	}
	return s
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
