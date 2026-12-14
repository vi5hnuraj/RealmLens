package vm

// ErrorText returns the panic text recorded for this run.
func (t *Tracer) ErrorText() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.errText
}

// Steps returns how many source-level steps were recorded.
func (t *Tracer) Steps() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.steps
}

// Sections returns how many package sections were traced.
func (t *Tracer) Sections() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.sections)
}
