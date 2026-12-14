package bigloop

// A deliberately large execution: 300 loop turns with arithmetic and a log
// every 50 turns. It exists to measure tracing overhead on a bigger run.

var Total int
var Last int

func add(n int) int {
	Total = Total + n
	return Total
}

func main() {
	for i := 0; i < 300; i++ {
		Last = add(i)
		if i%50 == 0 {
			println("turn", i, "total", Total)
		}
	}
	println("final", Total, Last)
}
