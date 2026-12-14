package multipkg

import "gno.land/p/demo/rlmath"

// Calls into an imported package, so the trace has frames from two packages.

func total(n int) int {
	sum := 0
	for i := 1; i <= n; i++ {
		sum = sum + rlmath.Double(i)
	}
	return sum
}

func main() {
	println("double 4 =", rlmath.Double(4))
	println("sum =", total(3))
}
