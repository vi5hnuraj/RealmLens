package execerror

// A real execution error: index out of range. It is not a user panic string,
// so the error node shows the VM error text.

func pick(list []int, i int) int {
	return list[i]
}

func main() {
	values := []int{1, 2, 3}
	println("picking")
	println(pick(values, 7))
}
