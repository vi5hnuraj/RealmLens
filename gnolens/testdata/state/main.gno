package state

// State mutations, several println calls and a panic that is recovered.

var Counter int
var Total int

func bump(n int) {
	Counter = Counter + n
	Total = Total + n
}

func safe() string {
	msg := "no panic"
	func() {
		defer func() {
			if r := recover(); r != nil {
				msg = "recovered: " + r.(string)
			}
		}()
		panic("inner boom")
	}()
	return msg
}

func main() {
	bump(1)
	println("after one:", Counter)
	bump(2)
	println("after three:", Counter, Total)
	msg := safe()
	println(msg, Counter)
}
