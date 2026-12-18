package callctx

import (
	"chain/runtime"
	"chain/runtime/unsafe"
)

// Inspect prints the execution context values seeded for a local call-mode
// reproduction. It is a test fixture, not a real realm.
func Inspect(cur realm) string {
	caller := unsafe.OriginCaller()
	coins := unsafe.OriginSend()
	println("origin caller", caller.String())
	println("origin height", runtime.ChainHeight())
	for _, c := range coins {
		println("origin coin", c.Denom, c.Amount)
	}
	return caller.String()
}
