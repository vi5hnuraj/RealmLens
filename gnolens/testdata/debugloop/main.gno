package debugloop

// An endless loop, used to test Pause and Stop while the VM is running.

func main() {
	n := 0
	for {
		n = n + 1
	}
}
