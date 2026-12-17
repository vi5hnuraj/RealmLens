package debugpanic

// A panic reached through a helper call, with a local value to inspect.

func fail(msg string) {
	label := "failing"
	panic(msg + " " + label)
}

func main() {
	n := 7
	println("before panic", n)
	fail("debug boom")
}
