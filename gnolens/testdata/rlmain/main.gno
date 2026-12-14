package rlmain

import "gno.land/r/demo/rlbank"

// Calls into another realm with cross(cur), which is the Gno equivalent of a
// cross-program invocation.

func depositTwice(cur realm, n int) int {
	first := rlbank.Deposit(cross(cur), n)
	second := rlbank.Deposit(cross(cur), n)
	return first + second
}

func main(cur realm) {
	total := depositTwice(cross(cur), 5)
	println("main sees total", total)
}
