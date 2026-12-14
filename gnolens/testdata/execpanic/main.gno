package execpanic

// Demo flow: a manager calls a treasury helper, which calls a
// total helper. The last call is intentionally wrong, like the demo's
// contribution bug, so the trace has a real error node.

var total int

func add(n int) int {
	total = total + n
	return total
}

func deposit(n int) int {
	println("deposit", n)
	value := add(n)
	return value * 10
}

func main() {
	a := deposit(2)
	b := deposit(3)
	println("running", a+b)
	panic("campaign vault is short by 10")
}
