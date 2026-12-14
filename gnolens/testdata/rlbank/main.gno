package rlbank

// A realm called by another realm. `cur realm` makes Deposit a crossing
// function, so the call appears in the trace as a realm boundary.

var Total int

func Deposit(cur realm, n int) int {
	Total = Total + n
	println("bank deposit", n, "total", Total)
	return Total
}

func Balance(cur realm) int {
	return Total
}
