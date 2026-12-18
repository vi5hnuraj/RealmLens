package callargs

// Add is a normal crossing function with int arguments.
func Add(cur realm, a int, b int) int {
	return a + b
}

// NonCrossing has no realm parameter and must be rejected for MsgCall.
func NonCrossing(a int) int {
	return a
}

// Unsupported takes a slice of int, which has no safe decoded-string conversion.
func Unsupported(cur realm, xs []int) int {
	return len(xs)
}

// Sum is variadic, so the keeper argument-count rules can be exercised.
func Sum(cur realm, nums ...int) int {
	total := 0
	for _, n := range nums {
		total += n
	}
	return total
}

// Bytes exercises []byte base64 conversion.
func Bytes(cur realm, b []byte) int {
	return len(b)
}

// Fixed exercises [4]byte base64 length checking.
func Fixed(cur realm, b [4]byte) int {
	return len(b)
}
