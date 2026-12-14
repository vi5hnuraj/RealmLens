package trace

// Value is one frame local rendered as a small tree.
//
// A scalar carries its text. A composite carries children, or a note that says
// why it has none. Kind is one of:
//
//	scalar, struct, array, slice, map, pointer, ref, unavailable
//
// The renderer never runs Gno code. A value it cannot read safely becomes
// "unavailable" with a reason, so a limit is never shown as a value.
type Value struct {
	Kind     string  `json:"kind"`
	Type     string  `json:"type,omitempty"`
	Text     string  `json:"text,omitempty"`
	Key      string  `json:"key,omitempty"`
	Children []Value `json:"children,omitempty"`
	Note     string  `json:"note,omitempty"`
}

// Limits for one value tree. They bound the work a large or cyclic value can
// cause, and they are reported, not hidden.
const (
	// MaxValueDepth is the deepest nesting the renderer follows.
	MaxValueDepth = 4
	// MaxValueItems is the most children rendered for one composite.
	MaxValueItems = 40
	// MaxValueNodes is the most nodes rendered for one local.
	MaxValueNodes = 400
)
