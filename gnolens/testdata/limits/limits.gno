package limits

// Values that test the renderer's limits and the no-guest-code rule: a five
// level nested map, a 45 element slice, a pointer cycle, and a type whose
// String method panics. The run panics on purpose, so the local variable dump
// is written.

type Node struct {
	Name string
	Next *Node
}

type Bomb struct {
	N int
}

func (b Bomb) String() string {
	panic("guest String method ran during inspection")
}

func main() {
	deep := map[string]map[string]map[string]map[string]map[string]int{
		"a": {"b": {"c": {"d": {"e": 1}}}},
	}
	many := make([]int, 45)
	for i := range many {
		many[i] = i
	}
	node := &Node{Name: "cycle"}
	node.Next = node
	bomb := Bomb{N: 7}

	println(len(deep), len(many), node.Name, bomb.N)
	panic("limits boom")
}
