package recursion

// Nested and recursive calls, so the trace has repeated frames at different
// depths and a real return value.

func factorial(n int) int {
	if n <= 1 {
		return 1
	}
	return n * factorial(n-1)
}

func fib(n int) int {
	if n < 2 {
		return n
	}
	return fib(n-1) + fib(n-2)
}

func main() {
	println("factorial 4 =", factorial(4))
	println("fib 5 =", fib(5))
}
