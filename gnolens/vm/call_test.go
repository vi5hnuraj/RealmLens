package vm

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/realmlens/gnolens/trace"
)

const (
	testCaller      = "g1d8yap89zasfcpfhvr7mrgqlsgve4zyw46pfzau"
	testCallerCoins = "10ugnot"
)

func callBaseOptions() Options {
	return Options{
		PkgDir:  filepath.Join("..", "testdata", "rlbank"),
		PkgPath: "gno.land/r/demo/rlbank",
		TxID:    "txcall",
		Mode:    "call",
		Caller:  testCaller,
	}
}

// Successful call: a crossing function runs through the real GnoVM, records a
// normal trace and marks the run as a local reproduction.
func TestCallModeReconstructsSuccessfulCall(t *testing.T) {
	opts := callBaseOptions()
	opts.TxID = "txcallok"
	opts.CallFunc = "Deposit"
	opts.CallArgs = []string{"7"}
	opts.BlockHeight = 42
	opts.BlockTimestamp = 1797170400
	res, out := runOpts(t, opts)

	if res.Err != "" {
		t.Fatalf("unexpected call panic: %s", res.Err)
	}
	if res.Mode != "call" {
		t.Fatalf("mode = %q, want call", res.Mode)
	}
	if !res.LocalReproduction {
		t.Fatal("call-mode run must be labelled LOCAL REPRODUCTION")
	}
	if res.HistoricalReplay {
		t.Fatal("call-mode run must never claim historical replay")
	}
	if res.Steps == 0 || res.Sections == 0 {
		t.Fatalf("no trace recorded: steps=%d sections=%d", res.Steps, res.Sections)
	}

	meta := readRunMeta(t, out, "txcallok", "gno.land~r~demo~rlbank")
	if meta.ExecutionMode != "call" {
		t.Fatalf("meta execution mode = %q, want call", meta.ExecutionMode)
	}
	if meta.Source != "local-reproduction" || !meta.LocalReproduction {
		t.Fatalf("run meta is not a local reproduction: %+v", meta)
	}
	if meta.HistoricalReplay == nil || *meta.HistoricalReplay {
		t.Fatalf("historicalReplay must be present and false: %+v", meta.HistoricalReplay)
	}
	if len(meta.Assumptions) == 0 {
		t.Fatal("call-mode run meta has no assumptions")
	}
	if meta.ReconstructionInputs == nil {
		t.Fatal("call-mode run meta has no reconstruction inputs")
	}
	in := meta.ReconstructionInputs
	if in.Package != "gno.land/r/demo/rlbank" || in.Function != "Deposit" {
		t.Fatalf("reconstruction target wrong: %+v", in)
	}
	if len(in.Args) != 1 || in.Args[0] != "7" {
		t.Fatalf("reconstruction args wrong: %+v", in.Args)
	}
	if in.Caller != testCaller || in.CallerVerification != "not-verified" {
		t.Fatalf("reconstruction caller wrong: %+v", in)
	}
	if len(in.Coins) != 0 {
		t.Fatalf("reconstruction coins wrong: %+v", in.Coins)
	}
	if in.BlockHeight != 42 || in.BlockTimestamp != 1797170400 {
		t.Fatalf("reconstruction block context wrong: %+v", in)
	}
	joined := strings.Join(meta.Assumptions, " ")
	for _, want := range []string{"LOCAL REPRODUCTION", "Missing historical state", "does not verify it against the on-chain source", "signatures are not verified", "fresh local package initialization"} {
		if !strings.Contains(joined, want) {
			t.Errorf("assumptions missing %q: %v", want, meta.Assumptions)
		}
	}

	rawMeta, err := os.ReadFile(filepath.Join(out, trace.RunFileName("txcallok", 0, "gno.land~r~demo~rlbank")))
	if err != nil {
		t.Fatalf("read run meta: %v", err)
	}
	if !strings.Contains(string(rawMeta), `"historicalReplay": false`) {
		t.Fatalf("run meta must write historicalReplay false explicitly: %s", rawMeta)
	}

	calls, err := trace.LoadCalls(filepath.Join(out,
		trace.CallFileName("txcallok", 0, "gno.land~r~demo~rlbank")))
	if err != nil {
		t.Fatalf("load calls: %v", err)
	}
	foundDeposit := false
	for _, ev := range calls {
		if ev.Kind == "enter" && ev.Function == "Deposit" && ev.Realm == "gno.land/r/demo/rlbank" {
			foundDeposit = true
		}
	}
	if !foundDeposit {
		t.Fatalf("call record has no Deposit entry: %+v", calls)
	}
}

// Caller, coins and block height reach the execution context where Gno
// exposes them. The fixture reads unsafe.OriginCaller, unsafe.OriginSend and
// runtime.ChainHeight.
func TestCallModeCarriesCallerCoinsAndHeight(t *testing.T) {
	opts := callBaseOptions()
	opts.PkgDir = filepath.Join("..", "testdata", "callctx")
	opts.PkgPath = "gno.land/r/demo/callctx"
	opts.TxID = "txcallctx"
	opts.CallFunc = "Inspect"
	opts.CallCoins = testCallerCoins
	opts.BlockHeight = 42
	opts.BlockTimestamp = 1797170400

	res, _ := runOpts(t, opts)
	if res.Err != "" {
		t.Fatalf("unexpected call panic: %s", res.Err)
	}
	joined := strings.Join(resLogs(t, res), "\n")
	for _, want := range []string{
		"origin caller " + testCaller,
		"origin height 42",
		"origin coin ugnot 10",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("logs missing %q: %s", want, joined)
		}
	}
}

func resLogs(t *testing.T, res *Result) []string {
	t.Helper()
	var out []string
	for _, name := range res.Files {
		if !strings.HasSuffix(name, ".json") {
			continue
		}
		if strings.Contains(name, "_run.json") || strings.Contains(name, "realmlens-sources") {
			continue
		}
		if strings.Contains(name, "_calls.json") || strings.Contains(name, "_diff.json") ||
			strings.Contains(name, "_callstates.json") || strings.Contains(name, "_ops.json") {
			continue
		}
		body, err := os.ReadFile(name)
		if err != nil {
			continue
		}
		// Logs live in the trace tree file; matching the raw text is enough
		// for the fixture strings, which are plain line messages.
		out = append(out, string(body))
	}
	return out
}

func TestCallModeRejectsInvalidCalls(t *testing.T) {
	callArgsOpts := func() Options {
		opts := callBaseOptions()
		opts.PkgDir = filepath.Join("..", "testdata", "callargs")
		opts.PkgPath = "gno.land/r/demo/callargs"
		opts.TxID = "txcallerr"
		return opts
	}
	tests := []struct {
		name string
		mut  func(*Options)
		code string
	}{
		{
			name: "unknown function",
			mut:  func(o *Options) { o.CallFunc = "Nope" },
			code: "invalid-function",
		},
		{
			name: "non-crossing function",
			mut: func(o *Options) {
				o.CallFunc = "NonCrossing"
				o.CallArgs = []string{"1"}
			},
			code: "non-crossing-function",
		},
		{
			name: "too few arguments",
			mut: func(o *Options) {
				o.CallFunc = "Add"
				o.CallArgs = []string{"1"}
			},
			code: "wrong-arity",
		},
		{
			name: "too many arguments",
			mut: func(o *Options) {
				o.CallFunc = "Add"
				o.CallArgs = []string{"1", "2", "3"}
			},
			code: "wrong-arity",
		},
		{
			name: "unsupported argument type",
			mut: func(o *Options) {
				o.CallFunc = "Unsupported"
				o.CallArgs = []string{"1"}
			},
			code: "unsupported-arg-type",
		},
		{
			name: "invalid int argument",
			mut: func(o *Options) {
				o.CallFunc = "Add"
				o.CallArgs = []string{"abc", "2"}
			},
			code: "invalid-arg",
		},
		{
			name: "non-canonical int argument",
			mut: func(o *Options) {
				o.CallFunc = "Add"
				o.CallArgs = []string{"007", "2"}
			},
			code: "invalid-arg",
		},
		{
			name: "invalid base64 argument",
			mut: func(o *Options) {
				o.CallFunc = "Bytes"
				o.CallArgs = []string{"%%%"}
			},
			code: "invalid-arg",
		},
		{
			name: "invalid caller",
			mut:  func(o *Options) { o.Caller = "not-a-bech32-address" },
			code: "invalid-caller",
		},
		{
			name: "invalid coins",
			mut:  func(o *Options) { o.CallCoins = "10" },
			code: "invalid-coins",
		},
		{
			name: "unsupported mode",
			mut:  func(o *Options) { o.Mode = "run" },
			code: "invalid-mode",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			opts := callArgsOpts()
			if tt.name != "unknown function" && tt.name != "non-crossing function" &&
				tt.name != "too few arguments" && tt.name != "too many arguments" &&
				tt.name != "unsupported argument type" && tt.name != "invalid int argument" &&
				tt.name != "non-canonical int argument" && tt.name != "invalid base64 argument" {
				opts.CallFunc = "Add"
				opts.CallArgs = []string{"1", "2"}
			}
			tt.mut(&opts)
			opts.OutDir = t.TempDir()
			opts.Stdout = io.Discard
			opts.MaxSteps = 10_000
			_, err := Run(opts)
			if err == nil {
				t.Fatal("expected a call error")
			}
			var ce *CallError
			if !errors.As(err, &ce) {
				t.Fatalf("error type = %T (%v), want *CallError", err, err)
			}
			if ce.Code != tt.code {
				t.Fatalf("code = %q, want %q (%v)", ce.Code, tt.code, err)
			}
		})
	}
}

// Supported decoded argument conversions from VMKeeper.Call still work.
func TestCallModeConvertsSupportedArgumentTypes(t *testing.T) {
	tests := []struct {
		name string
		fn   string
		args []string
	}{
		{"signed int", "Add", []string{"-2", "3"}},
		{"variadic ints", "Sum", []string{"1", "2", "3"}},
		{"variadic empty", "Sum", nil},
		{"bytes slice", "Bytes", []string{"aGVsbG8="}},
		{"fixed bytes", "Fixed", []string{"YWJjZA=="}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			opts := callBaseOptions()
			opts.PkgDir = filepath.Join("..", "testdata", "callargs")
			opts.PkgPath = "gno.land/r/demo/callargs"
			opts.TxID = "txcallconv"
			opts.CallFunc = tt.fn
			opts.CallArgs = tt.args
			res, _ := runOpts(t, opts)
			if res.Err != "" {
				t.Fatalf("unexpected call panic: %s", res.Err)
			}
		})
	}
}

// Optional-mode absence regression: default mode keeps the old behavior and
// does not add call-mode fields to the existing run metadata.
func TestDefaultModeUnchangedWithoutCallOptions(t *testing.T) {
	opts := Options{
		PkgDir:  filepath.Join("..", "testdata", "rlmain"),
		PkgPath: "gno.land/r/demo/rlmain",
		TxID:    "txdefault",
		Deps: []Dependency{{
			PkgPath: "gno.land/r/demo/rlbank",
			Dir:     filepath.Join("..", "testdata", "rlbank"),
		}},
	}
	res, out := runOpts(t, opts)
	if res.Err != "" {
		t.Fatalf("unexpected default run panic: %s", res.Err)
	}
	if res.Mode != "main" || res.LocalReproduction || res.HistoricalReplay {
		t.Fatalf("default mode labels changed: %+v", res)
	}
	if len(res.Assumptions) != 0 {
		t.Fatalf("default mode has assumptions: %v", res.Assumptions)
	}
	if res.Steps == 0 || res.Sections == 0 {
		t.Fatalf("default trace empty: steps=%d sections=%d", res.Steps, res.Sections)
	}
	metaPath := filepath.Join(out, trace.RunFileName("txdefault", 0, "gno.land~r~demo~rlmain"))
	body, err := os.ReadFile(metaPath)
	if err != nil {
		t.Fatalf("read run meta: %v", err)
	}
	for _, key := range []string{`"executionMode"`, `"source"`, `"localReproduction"`, `"historicalReplay"`, `"assumptions"`, `"reconstructionInputs"`} {
		if strings.Contains(string(body), key) {
			t.Errorf("default run meta gained %s: %s", key, body)
		}
	}
}

// End-to-end proof: fields decoded from a real mainnet /vm.m_call (block
// 2,256,906, index 0, hash tzxUHiUwvlT3Rq44OZJFshjw8vWVD9ZTq3vb/Am2Gdo=)
// are reconstructed locally through the real GnoVM. The local fixture has the
// decoded package path and Mint signature; it is not the historical source.
func TestDecodedMsgCallLocalReproduction(t *testing.T) {
	opts := Options{
		PkgDir:         filepath.Join("..", "testdata", "abt"),
		PkgPath:        "gno.land/r/akkadia/beta/abt",
		TxID:           "decodedmcall",
		Mode:           "call",
		CallFunc:       "Mint",
		CallArgs:       []string{"g1e2pugtdgfr0s4m0s34eyr9s385jwcv92568vud", "100000000"},
		Caller:         testCaller,
		CallCoins:      "",
		BlockHeight:    2256906,
		BlockTimestamp: 1797170400,
	}
	res, out := runOpts(t, opts)
	if res.Err != "" {
		t.Fatalf("decoded call reproduction panicked: %s", res.Err)
	}
	if res.Mode != "call" || !res.LocalReproduction || res.HistoricalReplay {
		t.Fatalf("decoded call labels wrong: mode=%q local=%v replay=%v",
			res.Mode, res.LocalReproduction, res.HistoricalReplay)
	}
	logs := strings.Join(resLogs(t, res), "\n")
	if !strings.Contains(logs, "minted 100000000 to g1e2pugtdgfr0s4m0s34eyr9s385jwcv92568vud") {
		t.Fatalf("decoded call did not run expected function: %s", logs)
	}
	meta := readRunMeta(t, out, "decodedmcall", "gno.land~r~akkadia~beta~abt")
	if meta.ExecutionMode != "call" || meta.Source != "local-reproduction" {
		t.Fatalf("decoded call meta not marked local reproduction: %+v", meta)
	}
	if meta.HistoricalReplay == nil || *meta.HistoricalReplay {
		t.Fatal("decoded call meta must say historicalReplay=false")
	}
	// The decoded tx attached no coins; the 23047ugnot in that transaction is
	// the fee, not a message send.
	if _, err := os.Stat(filepath.Join(out, trace.CallFileName("decodedmcall", 0, "gno.land~r~akkadia~beta~abt"))); err != nil {
		t.Fatalf("decoded call wrote no call record: %v", err)
	}
}
