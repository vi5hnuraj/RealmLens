package debugger

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// ManagerOptions configures a SessionManager. Zero values use the documented
// defaults. Tests set shorter TTLs and step limits.
type ManagerOptions struct {
	MaxSessions   int
	IdleTTL       time.Duration
	SweepInterval time.Duration
	MaxSteps      int
}

// Manager owns independent debugger sessions under one allowed package root.
type Manager struct {
	root string
	opts ManagerOptions

	mu       sync.Mutex
	sessions map[string]*Session

	stopCh   chan struct{}
	stopOnce sync.Once
	wg       sync.WaitGroup
}

var sessionIDRe = regexp.MustCompile(`^[a-f0-9]{32}$`)

// NewManager creates a manager with default limits.
func NewManager(root string) (*Manager, error) {
	return NewManagerWithOptions(root, ManagerOptions{})
}

// NewManagerWithOptions creates a manager and starts its idle janitor.
func NewManagerWithOptions(root string, opts ManagerOptions) (*Manager, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errf("invalid-package-root", "Debug package root is not a directory.")
	}
	if opts.MaxSessions <= 0 {
		opts.MaxSessions = maxSessions
	}
	if opts.IdleTTL <= 0 {
		opts.IdleTTL = 15 * time.Minute
	}
	if opts.SweepInterval <= 0 {
		opts.SweepInterval = 30 * time.Second
	}
	if opts.MaxSteps <= 0 {
		opts.MaxSteps = 5_000_000
	}
	if _, _, err := loadCatalog(abs); err != nil {
		return nil, err
	}
	m := &Manager{
		root:     abs,
		opts:     opts,
		sessions: make(map[string]*Session),
		stopCh:   make(chan struct{}),
	}
	m.wg.Add(1)
	go m.janitor()
	return m, nil
}

func (m *Manager) janitor() {
	defer m.wg.Done()
	ticker := time.NewTicker(m.opts.SweepInterval)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case now := <-ticker.C:
			m.sweep(now)
		}
	}
}

func (m *Manager) sweep(now time.Time) {
	m.mu.Lock()
	expired := make([]*Session, 0)
	for _, s := range m.sessions {
		if s.idleExpired(now, m.opts.IdleTTL) {
			expired = append(expired, s)
		}
	}
	m.mu.Unlock()
	for _, s := range expired {
		if _, ok := s.Stop(); !ok {
			continue
		}
		m.mu.Lock()
		if m.sessions[s.id] == s {
			delete(m.sessions, s.id)
		}
		m.mu.Unlock()
	}
}

// ListPackages returns the safe fixture catalog under the root.
func (m *Manager) ListPackages() ([]PackageInfo, error) {
	catalog, ids, err := loadCatalog(m.root)
	if err != nil {
		return nil, errf("invalid-package", "Could not read the debug package root.")
	}
	out := make([]PackageInfo, 0, len(ids))
	for _, id := range ids {
		out = append(out, catalog[id].Info)
	}
	return out, nil
}

func randomHex(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func randomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// Create starts one independent session for a catalog package id.
func (m *Manager) Create(packageID string, breakpoints []BreakpointInput) (string, string, State, error) {
	if !pkgIDRe.MatchString(packageID) {
		return "", "", State{}, errf("invalid-package", "A valid package id is required.")
	}
	catalog, _, err := loadCatalog(m.root)
	if err != nil {
		return "", "", State{}, errf("invalid-package", "Could not read the debug package root.")
	}
	mainEntry, ok := catalog[packageID]
	if !ok {
		return "", "", State{}, errf("invalid-package", "Package %q is not in the debug package catalog.", packageID)
	}
	deps, err := resolveDeps(mainEntry, catalog)
	if err != nil {
		return "", "", State{}, errf("invalid-package", "Could not resolve package dependencies.")
	}
	id, err := randomHex(16)
	if err != nil {
		return "", "", State{}, errf("internal", "Could not create a session id.")
	}
	token, err := randomToken()
	if err != nil {
		return "", "", State{}, errf("internal", "Could not create a session token.")
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.sessions) >= m.opts.MaxSessions {
		return "", "", State{}, errf("too-many-sessions", "At most %d debugger sessions can be open. Stop one first.", m.opts.MaxSessions)
	}
	s, err := newSession(id, token, mainEntry, deps, m.opts.MaxSteps, breakpoints)
	if err != nil {
		return "", "", State{}, err
	}
	m.sessions[id] = s
	s.start()
	state := s.waitSettled(10 * time.Second)
	if state.Status == StatusStarting {
		_, _ = s.Stop()
		delete(m.sessions, id)
		return "", "", State{}, errf("internal", "The debugger session did not reach its entry pause.")
	}
	return id, token, state, nil
}

func (m *Manager) lookupLocked(id, token string) (*Session, error) {
	if !sessionIDRe.MatchString(id) {
		return nil, errf("invalid-session", "Unknown debugger session.")
	}
	s, ok := m.sessions[id]
	if !ok {
		return nil, errf("invalid-session", "Unknown debugger session.")
	}
	if !s.checkToken(token) {
		return nil, errf("unauthorized", "This session token is not valid.")
	}
	return s, nil
}

// State returns a snapshot for an owned session.
func (m *Manager) State(id, token string) (State, error) {
	m.mu.Lock()
	s, err := m.lookupLocked(id, token)
	m.mu.Unlock()
	if err != nil {
		return State{}, err
	}
	return s.State(), nil
}

// Command sends an execution control command to an owned session.
func (m *Manager) Command(id, token, action string) (State, error) {
	m.mu.Lock()
	s, err := m.lookupLocked(id, token)
	m.mu.Unlock()
	if err != nil {
		return State{}, err
	}
	return s.Command(action)
}

// SetBreakpoints replaces breakpoints on an owned session.
func (m *Manager) SetBreakpoints(id, token string, inputs []BreakpointInput) (State, error) {
	m.mu.Lock()
	s, err := m.lookupLocked(id, token)
	m.mu.Unlock()
	if err != nil {
		return State{}, err
	}
	return s.SetBreakpoints(inputs)
}

// Source returns a loaded source file from an owned session.
func (m *Manager) Source(id, token, pkgPath, file string) (SourceContent, error) {
	m.mu.Lock()
	s, err := m.lookupLocked(id, token)
	m.mu.Unlock()
	if err != nil {
		return SourceContent{}, err
	}
	return s.Source(pkgPath, file)
}

// Delete stops an owned session safely and removes it from the manager.
func (m *Manager) Delete(id, token string) error {
	m.mu.Lock()
	s, err := m.lookupLocked(id, token)
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if _, ok := s.Stop(); !ok {
		return errf("stop-timeout", "The session did not stop before the timeout.")
	}
	m.mu.Lock()
	if m.sessions[id] == s {
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	return nil
}

// Close stops the janitor and every live session. It is safe to call twice.
func (m *Manager) Close() {
	m.stopOnce.Do(func() { close(m.stopCh) })
	m.wg.Wait()
	m.mu.Lock()
	list := make([]*Session, 0, len(m.sessions))
	for _, s := range m.sessions {
		list = append(list, s)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for _, s := range list {
		wg.Add(1)
		go func(s *Session) {
			defer wg.Done()
			_, _ = s.Stop()
		}(s)
	}
	wg.Wait()
	m.mu.Lock()
	m.sessions = make(map[string]*Session)
	m.mu.Unlock()
}

// SessionCount reports the current session count, including finished ones
// that have not been deleted or expired yet.
func (m *Manager) SessionCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.sessions)
}
