package execclean

// A successful run: nested calls and a log, no panic.

var count int

func bump(n int) int {
	count = count + n
	return count
}

func deposit(n int) int {
	value := bump(n)
	println("deposited", value)
	return value
}

func main() {
	a := deposit(4)
	println("final", a)
}
