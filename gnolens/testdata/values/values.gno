package values

// Composite values for the frame-local renderer: a struct, a slice of structs,
// a map, a pointer and a nested composite. The run panics on purpose, so the
// local variable dump is written.

type Item struct {
	Name  string
	Count int
	Tags  []string
}

func main() {
	item := Item{Name: "vault", Count: 3, Tags: []string{"a", "b"}}
	items := []Item{item, Item{Name: "second", Count: 5, Tags: []string{"c"}}}
	byName := map[string]int{"vault": 3, "second": 5}
	ptr := &item
	nested := []map[string][]int{{"x": []int{1, 2, 3}}}

	println("sizes", len(items), len(byName), ptr.Count, len(nested))
	panic("values boom")
}
