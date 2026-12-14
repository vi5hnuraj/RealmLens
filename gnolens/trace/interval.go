// Interval trees for source line ranges.
//
// The tree answers "which function declaration covers this source line".
// Build, Search, SearchFirst and SearchDeepest are the four operations on it.
// Variable ranges are not stored: Gno variables come from live machine frames.
package trace

// Interval is one [begin, end) range with a payload.
type Interval struct {
	Begin uint64
	End   uint64
	// Name is the function name at this span.
	Name string
	// File is the source file this range belongs to.
	File string
	// Depth is the lexical nesting depth.
	Depth uint32
}

// IntervalNode is one node of the tree: a midpoint and the spans that cross
// it.
type IntervalNode struct {
	center   uint64
	Overlaps []Interval
	Left     *IntervalNode
	Right    *IntervalNode
}

// BuildIntervalTree builds a search tree from spans, so a lookup by address
// visits a few nodes.
func BuildIntervalTree(ranges []Interval) *IntervalNode {
	if len(ranges) == 0 {
		return nil
	}

	points := make([]uint64, len(ranges))
	for i, r := range ranges {
		points[i] = (r.Begin + r.End) / 2
	}
	sortU64(points)
	center := points[len(points)/2]

	var overlaps, left, right []Interval
	for _, r := range ranges {
		switch {
		case r.End < center:
			left = append(left, r)
		case r.Begin > center:
			right = append(right, r)
		default:
			overlaps = append(overlaps, r)
		}
	}

	return &IntervalNode{
		center:   center,
		Overlaps: overlaps,
		Left:     BuildIntervalTree(left),
		Right:    BuildIntervalTree(right),
	}
}

func sortU64(v []uint64) {
	// Small helper to avoid importing sort in two files.
	for i := 1; i < len(v); i++ {
		for j := i; j > 0 && v[j] < v[j-1]; j-- {
			v[j], v[j-1] = v[j-1], v[j]
		}
	}
}

// Search appends every span that holds pc to results.
func (n *IntervalNode) Search(pc uint64, results *[]*Interval) {
	if n == nil {
		return
	}
	for i := range n.Overlaps {
		o := &n.Overlaps[i]
		if o.Begin <= pc && pc < o.End {
			*results = append(*results, o)
		}
	}
	if pc < n.center {
		n.Left.Search(pc, results)
	}
	if pc > n.center {
		n.Right.Search(pc, results)
	}
}

// SearchFirst returns the first span that holds pc, in tree order. It does not
// return the result of the recursive call, so a match below the current node
// is lost; Search and SearchDeepest do not have that limit.
func (n *IntervalNode) SearchFirst(pc uint64) *Interval {
	if n == nil {
		return nil
	}
	for i := range n.Overlaps {
		o := &n.Overlaps[i]
		if o.Begin <= pc && pc < o.End {
			return o
		}
	}
	if pc < n.center {
		return n.Left.SearchFirst(pc)
	}
	if pc > n.center {
		return n.Right.SearchFirst(pc)
	}
	return nil
}

// SearchDeepest returns the span with the greatest depth that holds pc.
func (n *IntervalNode) SearchDeepest(pc uint64) *Interval {
	if n == nil {
		return nil
	}
	var best *Interval

	for i := range n.Overlaps {
		iv := &n.Overlaps[i]
		if iv.Begin <= pc && pc < iv.End {
			if best == nil || iv.Depth > best.Depth {
				best = iv
			}
		}
	}

	if pc < n.center {
		if cand := n.Left.SearchDeepest(pc); cand != nil {
			if best == nil || cand.Depth > best.Depth {
				best = cand
			}
		}
	} else if pc > n.center {
		if cand := n.Right.SearchDeepest(pc); cand != nil {
			if best == nil || cand.Depth > best.Depth {
				best = cand
			}
		}
	}

	return best
}

// SourceIndex holds per-file interval trees built from parsed Gno source.
type SourceIndex struct {
	trees map[string]*IntervalNode
}

// NewSourceIndex builds one tree per file.
func NewSourceIndex(rangesByFile map[string][]Interval) *SourceIndex {
	idx := &SourceIndex{trees: make(map[string]*IntervalNode, len(rangesByFile))}
	for file, ranges := range rangesByFile {
		idx.trees[file] = BuildIntervalTree(ranges)
	}
	return idx
}

// FunctionAt returns the function that declares this line, if any.
func (s *SourceIndex) FunctionAt(file string, line uint64) (string, bool) {
	if s == nil {
		return "", false
	}
	tree := s.trees[file]
	if tree == nil {
		return "", false
	}
	if iv := tree.SearchDeepest(line); iv != nil {
		return iv.Name, true
	}
	return "", false
}
