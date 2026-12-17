package debugstep

// Nested calls, loops, composite values and a function value for inspection.

type Pair struct {
	A int
	B string
}

var Total int

func add(a, b int) int {
	sum := a + b
	return sum
}

func main() {
	x := 3
	y := 4
	fn := add
	sum := add(x, y)
	p := Pair{A: sum, B: "ok"}
	list := []int{1, 2, 3}
	values := map[string]int{"x": x, "sum": sum}
	for i := 0; i < 2; i++ {
		Total += list[i]
	}
	println("sum", sum, p.B, Total, fn != nil)
}
